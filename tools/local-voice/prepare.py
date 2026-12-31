"""Prepare the pinned English speech pack without loading remote Python code."""
import hashlib
import json
from importlib import metadata, resources
from pathlib import Path
import shutil
import sys
import tempfile
import urllib.request

ASR = "istupakov/tinyasr-onnx/resolve/0581053930cfdbe9fa4b5ba105046b0f258f5e70/en-ru-uk"
TTS = "KittenML/kitten-tts-nano-0.8-fp32/resolve/e73cfb095bd949c786ccdcf3b8ab04eb36c47442"
FILES = {
    "LICENSE": (ASR.rsplit("/", 1)[0], "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986"),
    "config.json": (ASR, "b0867daa581ff96ac12a2130d8e2fdeafc68be89049ddc286ecb5450f0289fae"),
    "tokens.json": (ASR, "008f37348ae8075df2ba0ad6a0772d5a924dfe54da2c23948d9e34cc4032093d"),
    "decoder.int8.onnx": (ASR, "daca3c56f4c2d6807368d39b694fe90f44b900836d1a097e91ceb5db7c8f0506"),
    "encoder.int8.onnx": (ASR, "c23500f495482b7f6804dd1f32b1965866ce48dc7674f9bf9a5d2c343b657686"),
    "joiner.int8.onnx": (ASR, "8553e6e724ae635bb8ef9360fbea320c79b69f75fbadb8f9830cf3edb9155ca8"),
    "kitten_tts_nano_v0_8.onnx": (TTS, "320564d2615f235de972ca27a7f39551c94185cfa24ca85b07a29084135f1e5e"),
    "voices.npz": (TTS, "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f"),
}


def valid(path, digest):
    if not path.is_file():
        return False
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest() == digest


def fetch(target, url, digest):
    if valid(target, digest):
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
        download = Path(temporary) / target.name
        with urllib.request.urlopen(url, timeout=90) as source, download.open("wb") as output:
            shutil.copyfileobj(source, output)
        if not valid(download, digest):
            raise ValueError(f"Invalid SHA-256 for {target.name}")
        download.replace(target)


def prepare(root):
    root.mkdir(parents=True, exist_ok=True)
    for notice in ("kitten.LICENSE", "models.NOTICE"):
        shutil.copyfile(Path(__file__).with_name(notice), root / notice)
    for name, (repo, digest) in FILES.items():
        target = root / ("tinyasr.LICENSE" if name == "LICENSE" else name)
        fetch(target, f"https://huggingface.co/{repo}/{name}", digest)


def android(root):
    import cmudict
    import numpy as np
    from speech import English

    data = resources.files("onnx_asr.preprocessors") / "data"
    (root / "kaldi.onnx").write_bytes((data / "kaldi_vosk.onnx").read_bytes())
    (root / "onnx-asr.LICENSE").write_text(metadata.distribution("onnx-asr").read_text("licenses/LICENSE"), encoding="utf8")
    (root / "cmudict.LICENSE").write_bytes((resources.files("cmudict") / "data" / "LICENSE").read_bytes())
    with np.load(root / "voices.npz") as voices:
        voices["expr-voice-2-f"].astype("<f4").tofile(root / "bella.bin")
    tokens = json.loads((root / "tokens.json").read_text(encoding="utf8"))
    (root / "english.txt").write_text("\n".join(tokens[:1056]).replace("▁", " "), encoding="utf8")
    english = English()
    (root / "symbols.txt").write_text(English.symbols, encoding="utf8")
    with (root / "phonemes.tsv").open("w", encoding="utf8", newline="\n") as output:
        for word in sorted(set(cmudict.words()) | set(English.digits) | set("abcdefghijklmnopqrstuvwxyz")):
            if word.isascii() and word.replace("'", "").isalpha():
                print(word, english.phones(word), sep="\t", file=output)


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    prepare(directory)
    if "--android" in sys.argv:
        android(directory)
