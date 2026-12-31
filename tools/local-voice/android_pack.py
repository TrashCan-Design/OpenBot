"""Build Android assets. A prepared Python interpreter may be supplied for offline builds."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import venv

tools = Path(__file__).resolve().parent
target = Path(sys.argv[1]).resolve()
cache = target.parent.parent / "speech-build"
python = os.getenv("OPENBOT_VOICE_PYTHON")
if not python:
    environment = cache / "venv"
    venv.create(environment, with_pip=True)
    python = environment / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:", "-r", tools / "requirements.txt"], check=True)
models = cache / "models"
subprocess.run([python, tools / "prepare.py", models, "--android"], check=True)
target.mkdir(parents=True, exist_ok=True)
for name in ["kaldi.onnx", "decoder.int8.onnx", "encoder.int8.onnx", "joiner.int8.onnx",
             "kitten_tts_nano_v0_8.onnx", "english.txt", "symbols.txt", "phonemes.tsv", "bella.bin",
             "cmudict.LICENSE", "onnx-asr.LICENSE", "tinyasr.LICENSE", "kitten.LICENSE", "models.NOTICE"]:
    shutil.copyfile(models / name, target / name)
