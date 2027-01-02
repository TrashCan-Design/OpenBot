import json
import math
from pathlib import Path
import queue
import re
import sys
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import onnx_asr
from scipy.signal import butter, resample_poly, sosfilt

from speech import Bella, options


def load(root):
    return onnx_asr.load_model(path=root, quantization="int8", providers=["CPUExecutionProvider"], sess_options=options())


def pick_mic(sd):
    for api in sd.query_hostapis():
        index = api["default_input_device"]
        if "WASAPI" in api["name"] and index >= 0:
            device = sd.query_devices(index)
            rate = int(device["default_samplerate"])
            channels = min(2, int(device["max_input_channels"]))
            try:
                sd.check_input_settings(device=index, samplerate=rate, channels=channels, dtype="float32")
                return index, rate, channels
            except (sd.PortAudioError, ValueError):
                continue
    return None, int(sd.query_devices(kind="input")["default_samplerate"]), 1


class Gate:
    def __init__(self, rate, voice=False):
        self.voice = voice
        self.speaking = False
        self.level = 0
        divisor = math.gcd(rate, 16000)
        self.ratio = 16000 // divisor, rate // divisor
        self.filter = butter(2, 40, btype="highpass", fs=16000, output="sos")
        self.state = np.zeros((1, 2))
        self.pre = deque(maxlen=4)
        self.calibration = []
        self.skip = 3
        self.frames = []
        self.quiet = 0

    def push(self, samples):
        if self.ratio != (1, 1):
            samples = resample_poly(samples, *self.ratio)
        audio, self.state = sosfilt(self.filter, samples, zi=self.state)
        rms = float(np.sqrt(np.mean(audio**2)))
        if self.skip:
            self.skip -= 1
        elif len(self.calibration) < 4:
            self.calibration.append(rms)
            self.threshold = max(0.007, float(np.median(self.calibration)) * 2.5)
        elif self.speaking or rms > self.threshold:
            self.speaking = True
            self.frames.extend(self.pre)
            self.pre.clear()
            self.frames.append((audio, rms))
            self.quiet = 0 if rms > self.threshold else self.quiet + 1
        else:
            self.pre.append((audio, rms))
        if len(self.calibration) == 4:
            self.level = round(min(1.0, max(0.0, rms / self.threshold - 1) ** 0.5 / 3), 2)
        return self.paused or (not self.voice and len(self.frames) >= 150)

    @property
    def paused(self):
        return self.quiet >= (30 if self.voice else 13)

    def take_segment(self):
        audio = self.snapshot()
        self.frames.clear()
        return audio

    def snapshot(self):
        active = [i for i, (_, rms) in enumerate(self.frames) if rms > self.threshold * 0.55]
        if not active:
            return None
        parts = self.frames[max(0, active[0]-3):active[-1]+4]
        audio = np.concatenate([a for a, _ in parts])
        if len(audio) < 1600:
            return None
        rms = np.sqrt(np.mean(audio**2))
        return np.clip(audio * (0.08 / rms if rms > 1e-4 else 1), -0.98, 0.98).astype(np.float32)


def decode(model, audio):
    if audio is None:
        return ""
    result = model.recognize(audio, sample_rate=16000, language="en")
    return str(getattr(result, "text", result)).strip()


def emit(**values):
    print(json.dumps(values), flush=True)


def send_cue(text):
    return bool(re.search(r"(?<![\w-])go\s+ahead[.!?,…]*\s*$", text, re.IGNORECASE))


def capture(sd, model, stop, voice=False):
    device, rate, channels = pick_mic(sd)
    gate = Gate(rate, voice)
    pending = queue.Queue(maxsize=30)
    overflow = threading.Event()

    def receive(data, count, timing, status):
        if stop.is_set():
            return
        try:
            if status.input_overflow:
                overflow.set()
            pending.put_nowait(data.mean(axis=1).copy())
        except queue.Full:
            overflow.set()

    if stop.is_set():
        return
    with ThreadPoolExecutor(max_workers=1) as pool:
        worker = None
        segments = []

        def transcript(tail, parts=segments):
            return " ".join(filter(None, [*(part.result() for part in parts), tail])).strip()

        last = 0
        level = 0
        cue_check = None
        confirmed = None
        with sd.InputStream(device=device, samplerate=rate, channels=channels, dtype="float32",
                            blocksize=round(rate / 10), callback=receive) as stream:
            ready = False
            while True:
                if overflow.is_set() or (not stop.is_set() and not stream.active):
                    raise RuntimeError("Microphone interrupted")
                try:
                    frame = pending.get(timeout=0.1)
                except queue.Empty:
                    if stop.is_set():
                        break
                    continue
                if gate.push(frame):
                    break
                if stop.is_set():
                    continue
                if not ready and len(gate.calibration) == 4:
                    ready = True
                    emit(ready=True)
                if gate.level != level:
                    level = gate.level
                    emit(level=level)
                if voice:
                    if gate.quiet == 0:
                        cue_check = None
                    elif gate.quiet == 4:
                        cue_check = pool.submit(decode, model, gate.snapshot())
                        cue_segments = segments.copy()
                    if cue_check and cue_check.done() and pending.empty():
                        candidate = transcript(cue_check.result(), cue_segments)
                        cue_check = None
                        if send_cue(candidate):
                            confirmed = candidate
                            break
                if worker and worker.done():
                    emit(text=transcript(worker.result()), partial=True)
                    worker = None
                if len(gate.frames) >= 150:
                    segments.append(pool.submit(decode, model, gate.take_segment()))
                    worker = None
                elif len(gate.frames) >= 3 and not worker and time.monotonic() - last >= 0.35:
                    last = time.monotonic()
                    worker = pool.submit(decode, model, gate.snapshot())
        final = confirmed or transcript(pool.submit(decode, model, gate.snapshot()).result())
        if voice and (confirmed or gate.paused) and not stop.is_set() and not overflow.is_set():
            emit(text=final, partial=False, paused=True)
        else:
            emit(text=final, partial=False)


def main():
    import sounddevice as sd
    root = Path(__file__).parent / "models"
    request = json.loads(sys.stdin.buffer.raw.readline(8192))
    if request["mode"] == "read":
        for audio in Bella(root).generate(request["text"]):
            if len(audio):
                sd.play(audio, 24000, blocking=True)
    elif request["mode"] == "listen":
        stop = threading.Event()

        def finish():
            import os
            os.read(0, 1)
            stop.set()

        threading.Thread(target=finish, daemon=True).start()
        capture(sd, load(root), stop, request.get("voice") is True)
    else:
        raise ValueError("Unknown mode")


if __name__ == "__main__":
    main()
