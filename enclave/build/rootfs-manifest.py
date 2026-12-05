#!/usr/bin/env python3
"""List what an exported root filesystem contributes to the application ramdisk.

One line per entry: type, mode, owner, size, content hash or link target, path.
Timestamps are left out because assemble.py sets them to zero. Two builds whose
listings are equal produce the same ramdisk; `diff` of two listings names every
file that makes independent builds disagree.
"""
import hashlib
import sys
import tarfile

KINDS = {tarfile.REGTYPE: "file", tarfile.AREGTYPE: "file", tarfile.DIRTYPE: "dir", tarfile.SYMTYPE: "symlink",
         tarfile.LNKTYPE: "hardlink", tarfile.CHRTYPE: "char", tarfile.BLKTYPE: "block", tarfile.FIFOTYPE: "fifo"}


def lines(archive):
    for member in archive:
        kind = KINDS.get(member.type)
        if kind is None:
            raise SystemExit(f"{member.name}: unsupported tar entry type {member.type!r}")
        detail = "-"
        if kind == "file":
            digest = hashlib.sha256()
            with archive.extractfile(member) as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
            detail = digest.hexdigest()
        elif kind in ("symlink", "hardlink"):
            detail = member.linkname
        elif kind in ("char", "block"):
            detail = f"{member.devmajor}:{member.devminor}"
        size = member.size if kind == "file" else 0
        name = member.name.removeprefix("./").rstrip("/") or "."
        yield f"{kind} {member.mode:04o} {member.uid}:{member.gid} {size} {detail} {name}"


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: rootfs-manifest.py <rootfs.tar>")
    with tarfile.open(sys.argv[1], "r:") as archive:
        listing = sorted(lines(archive), key=lambda line: line.split(" ", 5)[5])
    sys.stdout.write("\n".join(listing) + "\n")


if __name__ == "__main__":
    main()
