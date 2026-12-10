#!/usr/bin/env python3
"""Prepare one explicitly identified, whole EBS data disk. Never force a format."""
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys

MOUNT = Path("/var/lib/signer-postgres")


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def select_disk(devices, volume_id):
    matches = [d for d in devices if (d.get("serial") or "").strip() == volume_id.replace("-", "")]
    if len(matches) != 1:
        raise ValueError("Expected exactly one NVMe device matching the supplied EBS volume ID")
    disk = matches[0]
    if disk["type"] != "disk" or disk.get("children"):
        raise ValueError("Refusing a partitioned or non-disk device")
    mounts = [p for p in disk.get("mountpoints", []) if p]
    if any(p != str(MOUNT) for p in mounts):
        raise ValueError("Refusing a device mounted anywhere except the database mount")
    if disk.get("fstype") not in (None, "", "xfs"):
        raise ValueError("Refusing an existing filesystem other than XFS")
    return disk


def prepare(volume_id):
    if not re.fullmatch(r"vol-[0-9a-f]{8,17}", volume_id):
        raise ValueError("Expected an EBS volume ID")
    devices = json.loads(run("lsblk", "--json", "--paths", "--output", "PATH,TYPE,SERIAL,FSTYPE,MOUNTPOINTS"))["blockdevices"]
    disk = select_disk(devices, volume_id)
    device = disk["path"]
    if os.path.ismount(MOUNT) and str(MOUNT) not in disk.get("mountpoints", []):
        raise ValueError("The database mount already belongs to a different volume")
    if MOUNT.exists() and not os.path.ismount(MOUNT) and any(MOUNT.iterdir()):
        raise ValueError("Refusing to hide existing files underneath a new mount")
    # Even a filesystem not recognized by lsblk may have signatures or a partition table.
    changed = not bool(disk.get("fstype"))
    if changed:
        signatures = json.loads(run("wipefs", "--no-act", "--json", device))["signatures"]
        if signatures:
            raise ValueError("Refusing to format a disk containing existing signatures")
        run("mkfs.xfs", device)
    uuid = run("blkid", "-s", "UUID", "-o", "value", device)
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", uuid):
        raise ValueError("Expected a filesystem UUID")
    if os.path.ismount(MOUNT):
        mounted_uuid = run("findmnt", "--noheadings", "--mountpoint", str(MOUNT), "--output", "UUID")
        if mounted_uuid != uuid:
            raise ValueError("The database mount already belongs to a different volume")
    return {"changed": changed, "uuid": uuid}


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2 or os.geteuid() != 0:
            raise ValueError("Run as root with one EBS volume ID")
        if not re.fullmatch(r"vol-[0-9a-f]{8,17}", sys.argv[1]):
            raise ValueError("Expected an EBS volume ID")
        Path("/run/lock").mkdir(exist_ok=True)
        with open("/run/lock/signer-volume-" + sys.argv[1], "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            print(json.dumps(prepare(sys.argv[1])))
    except (ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
