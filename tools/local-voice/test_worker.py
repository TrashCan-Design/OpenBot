import math
import os
import unittest
import threading
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from scipy.signal import resample_poly
from worker import capture, Gate, Bella, decode, load, pick_mic, send_cue


class SpeechTest(unittest.TestCase):
    def test_select_device(self):
        api = SimpleNamespace(query_hostapis=lambda: [{"name": "Windows WASAPI", "default_input_device": 2}],
                              query_devices=lambda *a, **kw: {"default_samplerate": 48000, "max_input_channels": 6},
                              check_input_settings=lambda **kw: None, PortAudioError=RuntimeError)
        self.assertEqual(pick_mic(api), (2, 48000, 2))
        api.check_input_settings = lambda **kw: (_ for _ in ()).throw(RuntimeError())
        self.assertEqual(pick_mic(api), (None, 48000, 1))

    def test_gate(self):
        for rate in [16000, 44100, 48000]:
            gate = Gate(rate)
            quiet = np.zeros(rate // 10)
            speech = np.sin(np.arange(rate // 10) * 2 * math.pi * 400 / rate) * 0.2
            for frame in [speech]*3 + [quiet]*18:
                self.assertFalse(gate.push(frame))
            self.assertIsNone(gate.snapshot())
            for frame in [speech]*10 + [quiet]*12:
                self.assertFalse(gate.push(frame))
            self.assertTrue(gate.push(quiet))
            data = gate.snapshot()
            self.assertGreater(gate.frames[14][1], gate.threshold * 0.55)
            self.assertLess(gate.frames[15][1], gate.threshold * 0.55)
            self.assertEqual(data.size, 1600 * 17)
            self.assertLessEqual(np.max(np.abs(data)), 0.981)
            self.assertAlmostEqual(np.sqrt(np.mean(data**2)), 0.08, places=4)

    def test_calibration_and_manual_flush(self):
        stop = threading.Event()
        events = []
        class Stream:
            active = True
            def __init__(self, **kwargs):
                self.callback = kwargs["callback"]
            def __enter__(self):
                quiet = np.zeros((1600, 1))
                tone = np.sin(np.arange(1600) * 0.3).reshape(-1, 1)
                for frame in [quiet]*7 + [tone]*5:
                    self.callback(frame, len(frame), None, SimpleNamespace(input_overflow=False))
                return self
            def __exit__(self, *args):
                pass

        def record(**info):
            events.append(info)
            if info.get("ready"):
                self.assertEqual(len(gate.calibration), 4)
                self.assertFalse(gate.frames)
                stop.set()
        gate = Gate(16000)
        def transcribe(model, audio):
            self.assertEqual(len(audio), 5 * 1600)
            return "words" if audio is not None else ""
        with patch("worker.pick_mic", return_value=(None, 16000, 1)), patch("worker.Gate", return_value=gate), \
             patch("worker.emit", side_effect=record), patch("worker.decode", side_effect=transcribe):
            capture(SimpleNamespace(InputStream=Stream), None, stop)
        self.assertEqual(events[0], {"ready": True})
        self.assertEqual(events[-1], {"text": "words", "partial": False})

    def test_voice_waits_for_three_seconds_across_segments(self):
        gate = Gate(16000, voice=True)
        silent = np.zeros(1600)
        tone = np.sin(np.arange(1600) * 2 * math.pi * 400 / 16000) * 0.08
        for frame in [silent]*20 + [tone]*10 + [silent]*29 + [tone]*107:
            self.assertFalse(gate.push(frame))
        self.assertEqual(len(gate.frames), 150)
        self.assertIsNotNone(gate.take_segment())
        for _ in range(29):
            self.assertFalse(gate.push(silent))
        self.assertTrue(gate.push(silent))
        self.assertTrue(gate.paused)

    def test_go_ahead_requires_two_consecutive_words_at_the_end(self):
        for text in ["Go ahead", "Send this. GO AHEAD!", "go  ahead."]:
            self.assertTrue(send_cue(text))
        for text in ["go", "ahead", "go right ahead", "ago ahead", "go ahead of me", "go-ahead", "go aheadnow"]:
            self.assertFalse(send_cue(text))

    def test_go_ahead_shortens_only_a_voice_pause(self):
        quiet = np.zeros((1600, 1))
        tone = np.sin(np.arange(1600) * 0.3).reshape(-1, 1) * 0.2
        for voice, words, expected in [(True, "Go ahead.", 4), (False, "Go ahead.", 13),
                                       (True, "Go ahead with it.", 30)]:
            gate = Gate(16000, voice)
            events = []
            frames = iter([quiet]*7 + [tone]*10 + [quiet]*31)
            class Stream:
                def __init__(self, **kwargs):
                    self.callback = kwargs["callback"]

                def __enter__(self):
                    return self

                @property
                def active(self):
                    frame = next(frames)
                    self.callback(frame, len(frame), None, SimpleNamespace(input_overflow=False))
                    return True

                def __exit__(self, *args):
                    pass

            def submit(fn, *args):
                result = fn(*args)
                return SimpleNamespace(done=lambda: True, result=lambda: result)

            with patch("worker.pick_mic", return_value=(None, 16000, 1)), patch("worker.Gate", return_value=gate), \
                 patch("worker.emit", side_effect=lambda **info: events.append(info)), \
                 patch("worker.ThreadPoolExecutor.submit", side_effect=submit):
                capture(SimpleNamespace(InputStream=Stream), SimpleNamespace(recognize=lambda *a, **kw: words),
                        threading.Event(), voice)
            self.assertEqual(gate.quiet, expected)
            self.assertTrue(any(event.get("level", 0) > 0 for event in events))
            self.assertTrue(any(event.get("level") == 0 for event in events))
            self.assertEqual([event for event in events if event.get("partial") is False],
                             [{"text": words, "partial": False, **({"paused": True} if voice else {})}])

    def test_caps_continuous_speech(self):
        gate = Gate(16000)
        for _ in range(7):
            gate.push(np.zeros(1600))
        for i in range(150):
            self.assertEqual(gate.push(np.sin(np.arange(1600) * 0.3)), i == 149)
        self.assertEqual(len(gate.snapshot()), 240000)

    @unittest.skipUnless(os.getenv("VOICE_PACK"), "Provide a prepared pack for CPU inference")
    def test_local_inference(self):
        root = Path(os.environ["VOICE_PACK"])
        model = load(root)
        voice = Bella(root)
        self.assertFalse(decode(model, np.zeros(16000, dtype=np.float32)))
        self.assertEqual(list(voice.generate("  ")), [])
        for phrase, expected in [("The blue train arrives at nine tomorrow.", "blue train"),
                                 ("Your report is ready. Should I save it?", "report is ready"),
                                 ("Go ahead.", "go ahead")]:
            clip = np.concatenate(list(voice.generate(phrase)))
            self.assertTrue(np.isfinite(clip).all())
            gate = Gate(48000)
            audio = np.pad(resample_poly(clip, 2, 1), (48000, 96000))
            for pos in range(0, len(audio), 4800):
                if gate.push(audio[pos:pos+4800]):
                    break
            self.assertIn(expected, decode(model, gate.snapshot()).lower())


if __name__ == "__main__":
    unittest.main()
