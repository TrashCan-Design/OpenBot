import ctypes
import re

import espeakng_loader
import numpy as np
import onnxruntime as ort


def options():
    settings = ort.SessionOptions()
    settings.intra_op_num_threads = 4
    settings.inter_op_num_threads = 1
    settings.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return settings


class English:
    digits = "zero one two three four five six seven eight nine".split()
    # KittenTTS 0.8 indexes its IPA alphabet by the last occurrence of each symbol.
    symbols = '$;:,.!?¡¿—…"«»"" ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' + (
        "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘'̩'ᵻ"
    )

    def __init__(self):
        self.lib = espeakng_loader.load_library()
        if self.lib.espeak_Initialize(2, 0, espeakng_loader.get_data_path().encode(), 0x8000) <= 0:
            raise RuntimeError("Cannot initialize phonemizer")
        if self.lib.espeak_SetVoiceByName(b"en-us"):
            raise RuntimeError("Missing English voice")
        self.lib.espeak_TextToPhonemes.restype = ctypes.c_char_p

    def phones(self, text):
        data = ctypes.c_char_p(text.encode())
        parts = []
        while data.value:
            part = self.lib.espeak_TextToPhonemes(ctypes.byref(data), 1, 2)
            if part:
                parts.append(part.decode())
        return " ".join(parts).strip()


class Bella:
    def __init__(self, root):
        self.english = English()
        self.model = ort.InferenceSession(str(root / "kitten_tts_nano_v0_8.onnx"), options(), providers=["CPUExecutionProvider"])
        with np.load(root / "voices.npz") as voices:
            self.styles = voices["expr-voice-2-f"]

    def generate(self, text):
        text = re.sub(r"(?<=\d)\.(?=\d)", " point ", text[:1200]).replace("%", " percent ")
        text = re.sub(r"(?<!\w)-(?=\d)", "minus ", text)
        for sentence in re.split(r"[.!?\n]+", text):
            for chunk in re.findall(r".{1,140}(?:\s+|$)|.{1,140}", sentence.strip()):
                phones = self.english.phones(chunk)
                if not phones:
                    continue
                line = " ".join(re.findall(r"\w+|[^\w\s]", phones + ","))
                ids = [English.symbols.rfind(c) for c in line if c in English.symbols]
                if not ids:
                    continue
                index = min(len(chunk) + 1, len(self.styles) - 1)
                for start in range(0, len(ids), 400):
                    audio, = self.model.run(["waveform"], {
                        "input_ids": np.array([[0, *ids[start:start+400], 0]], dtype=np.int64),
                        "style": self.styles[index:index+1],
                        "speed": np.array([1.65 * 0.8], dtype=np.float32),
                    })
                    yield np.clip(audio[:-5000], -1, 1)
