"""Raw k6 output must survive packing, splitting, verifying and restoring unchanged."""

import gzip
import hashlib
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "archive-raw.sh"


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.bench = Path(temp.name)
        shutil.copy(SCRIPT, self.bench)
        self.raw = []
        for run in ("run-1", "run-2"):
            directory = self.bench / "results/set/original/fcfs-opening-drop" / run
            directory.mkdir(parents=True)
            raw = directory / "k6-raw.json.gz"
            raw.write_bytes(gzip.compress(os.urandom(3000), mtime=0))
            (directory / "k6-raw.sha256").write_text(f"{hashlib.sha256(raw.read_bytes()).hexdigest()}  {raw.name}  1 bytes\n")
            self.raw.append(raw)

    def archive(self, command):
        return subprocess.run(["/bin/bash", self.bench / "archive-raw.sh", command, "set"], stdin=subprocess.DEVNULL,
                              env={**os.environ, "RAW_PART_SIZE": "2048"}, capture_output=True, text=True, timeout=60)

    def test_pack_verify_and_restore_round_trip_in_several_parts(self):
        before = [raw.read_bytes() for raw in self.raw]
        packed = self.archive("pack")
        self.assertEqual(packed.returncode, 0, packed.stderr)
        self.assertGreater(len(list((self.bench / "raw-archive/set").glob("raw.tar.part-*"))), 2)
        self.assertEqual(self.archive("verify").returncode, 0)
        for raw in self.raw:
            raw.unlink()
        restored = self.archive("restore")
        self.assertEqual(restored.returncode, 0, restored.stderr)
        self.assertEqual([raw.read_bytes() for raw in self.raw], before)

    def test_damage_is_detected(self):
        self.assertEqual(self.archive("pack").returncode, 0)
        part = sorted((self.bench / "raw-archive/set").glob("raw.tar.part-*"))[0]
        part.write_bytes(b"x" + part.read_bytes()[1:])
        self.assertIn("damaged", self.archive("verify").stderr)

    def test_raw_output_that_differs_from_its_committed_checksum_is_not_packed(self):
        self.raw[0].write_bytes(b"changed")
        self.assertIn("checksum mismatch", self.archive("pack").stderr)
        self.assertFalse((self.bench / "raw-archive").exists())


if __name__ == "__main__":
    unittest.main()
