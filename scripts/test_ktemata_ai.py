"""Tests for the staleness guard in ktemata-ai (index vs archive fingerprint)."""

from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import time
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parent / "ktemata-ai.py"
spec = importlib.util.spec_from_file_location("ktemata_ai", MODULE_PATH)
ktemata_ai = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ktemata_ai)


def write_index(zim: Path, digest: str, mtime: float | None = None) -> None:
    index = Path(ktemata_ai.kiwixrag_index_path(str(zim)))
    index.mkdir(parents=True, exist_ok=True)
    metadata = index / "metadata.json"
    metadata.write_text(json.dumps({"zim_hash": digest, "chunk_count": 3}))
    if mtime is not None:
        os.utime(metadata, (mtime, mtime))


class FingerprintTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.zim = Path(self.dir.name) / "book.zim"
        self.zim.write_bytes(b"z" * 4096)

    def test_fingerprint_is_stable_and_size_sensitive(self):
        first = ktemata_ai.zim_fingerprint(str(self.zim))
        self.assertEqual(first, ktemata_ai.zim_fingerprint(str(self.zim)))
        self.zim.write_bytes(b"z" * 8192)
        self.assertNotEqual(first, ktemata_ai.zim_fingerprint(str(self.zim)))

    def test_missing_index_is_not_indexed(self):
        self.assertEqual(
            ktemata_ai.index_fingerprint_state(str(self.zim)),
            {"indexed": False, "stale": False},
        )

    def test_matching_fingerprint_is_fresh(self):
        write_index(self.zim, ktemata_ai.zim_fingerprint(str(self.zim)))
        self.assertEqual(
            ktemata_ai.index_fingerprint_state(str(self.zim)),
            {"indexed": True, "stale": False},
        )

    def test_replaced_archive_is_stale(self):
        write_index(self.zim, ktemata_ai.zim_fingerprint(str(self.zim)))
        self.zim.write_bytes(b"different archive")
        state = ktemata_ai.index_fingerprint_state(str(self.zim))
        self.assertTrue(state["indexed"])
        self.assertTrue(state["stale"])

    def test_metadata_without_a_fingerprint_is_not_stale(self):
        write_index(self.zim, "")
        self.assertFalse(ktemata_ai.index_fingerprint_state(str(self.zim))["stale"])


class MtimeTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.zim = Path(self.dir.name) / "book.zim"
        self.zim.write_bytes(b"z" * 4096)

    def test_newer_archive_than_index_is_stale(self):
        now = time.time()
        write_index(self.zim, "whatever", mtime=now - 60)
        self.assertTrue(ktemata_ai.index_mtime_state(str(self.zim))["stale"])

    def test_newer_index_than_archive_is_fresh(self):
        now = time.time()
        os.utime(self.zim, (now - 120, now - 120))
        write_index(self.zim, "whatever", mtime=now)
        self.assertFalse(ktemata_ai.index_mtime_state(str(self.zim))["stale"])


if __name__ == "__main__":
    unittest.main()
