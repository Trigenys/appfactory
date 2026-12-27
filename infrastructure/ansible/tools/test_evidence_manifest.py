import json
import os
from pathlib import Path
import tempfile
import unittest
from evidence_manifest import create, load_manifest, verify


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "records"
        self.root.mkdir()
        self.file = self.root / "audit.ndjson"
        self.file.write_bytes(b'{"synthetic":true}\n')

    def test_roundtrip(self):
        self.assertTrue(verify(self.root, create(self.root)))

    def test_modified_same_size(self):
        manifest = create(self.root)
        self.file.write_bytes(b'{"synthetic":null}\n')
        self.assertFalse(verify(self.root, manifest))

    def test_missing(self):
        (self.root / "second").write_bytes(b"x")
        manifest = create(self.root)
        (self.root / "second").unlink()
        self.assertFalse(verify(self.root, manifest))

    def test_extra(self):
        manifest = create(self.root)
        (self.root / "extra").write_bytes(b"x")
        self.assertFalse(verify(self.root, manifest))

    def test_symlink(self):
        (self.root / "alias").symlink_to(self.file)
        with self.assertRaises((OSError, ValueError)):
            create(self.root)

    def test_hardlink(self):
        os.link(self.file, self.root / "alias")
        with self.assertRaises(ValueError):
            create(self.root)

    def test_path_escape(self):
        manifest = create(self.root)
        manifest["files"][0]["name"] = "../outside"
        with self.assertRaises(ValueError):
            verify(self.root, manifest)

    def test_duplicate_entries(self):
        manifest = create(self.root)
        manifest["files"] *= 2
        with self.assertRaises(ValueError):
            verify(self.root, manifest)

    def test_duplicate_json_keys(self):
        path = self.root.parent / "manifest"
        path.write_text('{"schema":"a","schema":"b"}')
        with self.assertRaises(ValueError):
            load_manifest(path)

    def test_fifo_rejected(self):
        os.mkfifo(self.root / "pipe")
        with self.assertRaises(ValueError):
            create(self.root)

    def test_non_utc(self):
        manifest = create(self.root)
        manifest["created_at_utc"] = "2026-12-27T08:00:00"
        with self.assertRaises(ValueError):
            verify(self.root, manifest)


if __name__ == "__main__":
    unittest.main()
