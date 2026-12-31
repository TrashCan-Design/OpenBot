"""Build a self-contained Windows x64 speech runtime on the packaging host."""
import json
import os
from pathlib import Path, PureWindowsPath
import shutil
import sys
import tempfile
from zipfile import ZipFile

from prepare import FILES, fetch, prepare, valid

HERE = Path(__file__).resolve().parent
RUNTIME = json.loads((HERE / "windows-runtime.json").read_text(encoding="utf8"))


def unpack(archive, dest):
    with ZipFile(archive) as package:
        for item in package.infolist():
            path = PureWindowsPath(item.filename)
            if path.anchor or ".." in path.parts or ":" in item.filename:
                raise ValueError(f"Unsafe runtime path {item.filename}")
            if item.is_dir() or "tests" in path.parts or "test" in path.parts:
                continue
            if path.parts[0].endswith(".data"):
                if path.parts[1:3] != ("data", "Scripts") or path.suffix != ".dll":
                    continue
                path = PureWindowsPath(path.name)
            if "portaudio-binaries" in path.parts and path.suffix in (".dll", ".dylib") and not path.name.startswith("libportaudio64bit"):
                continue
            target = dest.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with package.open(item) as source, target.open("wb") as output:
                shutil.copyfileobj(source, output)


def stage(dest, cache):
    prepare(cache / "models")
    models = dest / "models"
    models.mkdir()
    for name, (_, digest) in FILES.items():
        filename = "tinyasr.LICENSE" if name == "LICENSE" else name
        shutil.copyfile(cache / "models" / filename, models / filename)
        if not valid(models / filename, digest):
            raise ValueError(f"Invalid staged model {filename}")
    for notice in ("kitten.LICENSE", "models.NOTICE"):
        shutil.copyfile(HERE / notice, models / notice)
    for entry in RUNTIME:
        url = entry["url"]
        archive = cache / "win" / url.rsplit("/", 1)[1]
        fetch(archive, url, entry["sha256"])
        unpack(archive, dest)
    for name in ("worker.py", "speech.py", "windows-runtime.json", "windows.NOTICE"):
        shutil.copyfile(HERE / name, dest / name)
    for name in ("python.exe", "python312._pth", "python312.zip", "msvcp140.dll", "msvcp140_1.dll",
                 "onnxruntime/capi/onnxruntime.dll", "espeakng_loader/espeak-ng.dll",
                 "_sounddevice_data/portaudio-binaries/libportaudio64bit.dll"):
        if not (dest / name).is_file():
            raise ValueError(f"Missing Windows speech dependency {name}")


def build(target, cache):
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise FileExistsError(f"Use a fresh Windows speech output directory: {target}")
    with tempfile.TemporaryDirectory(dir=target.parent) as scratch:
        dest = Path(scratch) / "local-voice"
        dest.mkdir()
        stage(dest, cache)
        dest.rename(target)


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(os.environ.get("OPENBOT_VOICE_CACHE", Path.home() / ".cache" / "openbot" / "windows-speech")))
