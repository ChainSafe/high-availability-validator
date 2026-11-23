import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("volume", Path(__file__).parents[1] / "roles/host/files/prepare-volume.py")
volume = importlib.util.module_from_spec(spec)
spec.loader.exec_module(volume)
VOLUME = "vol-0123456789abcdef0"
UUID = "12345678-1234-1234-1234-123456789abc"


def disk(**overrides):
    return dict(path="/dev/nvme1n1", type="disk", serial=VOLUME.replace("-", ""), fstype=None, mountpoints=[], **overrides)


class VolumeSafety(unittest.TestCase):
    def test_requires_unique_volume_identity(self):
        for devices in ([], [disk(), disk()]):
            with self.subTest(devices=devices), self.assertRaises(ValueError):
                volume.select_disk(devices, VOLUME)

    def test_rejects_root_partition_and_other_filesystem(self):
        cases = [
            {"children": [{"path": "/dev/nvme1n1p1"}]},
            {"mountpoints": ["/"]},
            {"fstype": "ext4"},
            {"type": "part"},
        ]
        for override in cases:
            candidate = disk()
            candidate.update(override)
            with self.subTest(override=override), self.assertRaises(ValueError):
                volume.select_disk([candidate], VOLUME)

    def test_blank_disk_is_formatted_once_and_uuid_reused(self):
        candidate = disk()
        formats = []
        def run(*args):
            if args[0] == "lsblk":
                return json.dumps({"blockdevices": [candidate]})
            if args[0] == "wipefs":
                return '{"signatures": []}'
            if args[0] == "mkfs.xfs":
                formats.append(args)
                candidate["fstype"] = "xfs"
                return ""
            if args[0] == "blkid":
                return UUID
            self.fail(args)
        with tempfile.TemporaryDirectory() as directory, patch.object(volume, "MOUNT", Path(directory)), patch.object(volume, "run", run):
            self.assertEqual(volume.prepare(VOLUME), {"changed": True, "uuid": UUID})
            self.assertEqual(volume.prepare(VOLUME), {"changed": False, "uuid": UUID})
        self.assertEqual(formats, [("mkfs.xfs", "/dev/nvme1n1")])

    def test_existing_signatures_are_not_formatted(self):
        def run(*args):
            if args[0] == "lsblk":
                return json.dumps({"blockdevices": [disk()]})
            if args[0] == "wipefs":
                return '{"signatures": [{"type": "gpt"}]}'
            self.fail("Unexpected modifying command: " + repr(args))
        with tempfile.TemporaryDirectory() as directory, patch.object(volume, "MOUNT", Path(directory)), patch.object(volume, "run", run), self.assertRaisesRegex(ValueError, "existing signatures"):
            volume.prepare(VOLUME)

    def test_refuses_to_hide_existing_data(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "existing").write_text("preserve")
            with patch.object(volume, "MOUNT", Path(directory)), patch.object(volume, "run", return_value=json.dumps({"blockdevices": [disk()]})), self.assertRaisesRegex(ValueError, "hide existing"):
                volume.prepare(VOLUME)

    def test_wrong_mounted_volume_fails_before_format(self):
        with patch.object(volume.os.path, "ismount", return_value=True), patch.object(volume, "run", return_value=json.dumps({"blockdevices": [disk()]})) as command, self.assertRaisesRegex(ValueError, "different volume"):
            volume.prepare(VOLUME)
        self.assertEqual(command.call_count, 1)


if __name__ == "__main__":
    unittest.main()
