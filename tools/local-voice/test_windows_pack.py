import hashlib
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from prepare import fetch
from windows_pack import build, unpack


class WindowsPackTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_offline_cache_requires_verified_bytes(self):
        target = self.root / "cached.whl"
        digest = hashlib.sha256(b"pinned").hexdigest()
        target.write_bytes(b"pinned")
        with patch("urllib.request.urlopen") as get:
            fetch(target, "https://example.invalid/runtime", digest)
            get.assert_not_called()
            target.write_bytes(b"corrupt")
            get.return_value = BytesIO(b"unexpected")
            with self.assertRaisesRegex(ValueError, "Invalid SHA-256"):
                fetch(target, "https://example.invalid/runtime", digest)
            self.assertEqual(target.read_bytes(), b"corrupt")
            get.return_value = BytesIO(b"pinned")
            fetch(target, "https://example.invalid/runtime", digest)
            self.assertEqual(target.read_bytes(), b"pinned")

    def test_never_publish_partial_pack_or_replace_existing_folder(self):
        target = self.root / "OpenBot Pilot" / "local-voice"
        with patch("windows_pack.stage", side_effect=ValueError("incomplete")):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                build(target, self.root)
            self.assertFalse(target.exists())
            target.mkdir()
            with self.assertRaises(FileExistsError):
                build(target, self.root)

    def test_app_local_dll_and_licenses(self):
        archive = self.root / "native.whl"
        with ZipFile(archive, "w") as package:
            package.writestr("native.data/data/Scripts/msvcp140.dll", b"dll")
            package.writestr("native.dist-info/licenses/LICENSE", b"license")
            package.writestr("native/tests/test.py", b"test")
        target = self.root / "runtime"
        unpack(archive, target)
        self.assertEqual((target / "msvcp140.dll").read_bytes(), b"dll")
        self.assertEqual((target / "native.dist-info/licenses/LICENSE").read_bytes(), b"license")
        self.assertFalse((target / "native/tests").exists())

    def test_reject_unsafe_windows_paths_even_on_linux(self):
        archive = self.root / "unsafe.whl"
        for name in ("../outside", r"folder\..\..\outside", "C:/outside", "/outside", "file:stream"):
            with self.subTest(name=name):
                with ZipFile(archive, "w") as package:
                    package.writestr(name, b"unexpected")
                with self.assertRaisesRegex(ValueError, "Unsafe runtime path"):
                    unpack(archive, self.root / "runtime")
        self.assertFalse((self.root / "outside").exists())


if __name__ == "__main__":
    unittest.main()
