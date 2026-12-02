#!/usr/bin/env python3
"""Build an application EIF from explicit inputs. Run in enclave/build/Dockerfile on Linux.

No Docker calls, AWS access, blob-directory mutation or kernel substitution.
The control adds its matching stock nsm.ko: a stock kernel cannot attest without it.
"""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def pack(root, output):
    # Fixed traversal, ownership, timestamps and gzip header for repeatable ramdisks.
    paths = sorted(root.rglob("*"), key=lambda p: (len(p.parts), str(p)))
    for path in paths:
        os.utime(path, (0, 0), follow_symlinks=False)
    names = b"\0".join(str(path.relative_to(root)).encode() for path in paths) + b"\0"
    with output.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as zipped:
        with tempfile.TemporaryFile() as archive:
            subprocess.run(["cpio", "--null", "--create", "--format=newc", "--owner=0:0", "--reproducible"],
                           cwd=root, input=names, stdout=archive, check=True)
            archive.seek(0)
            shutil.copyfileobj(archive, zipped)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", required=True, help="Image name")
    parser.add_argument("--version", required=True, help="Application version or source revision")
    parser.add_argument("--build-time", required=True, help="Fixed build timestamp from the recorded inputs")
    parser.add_argument("--hostname", default="enclave", help="Hostname normalized into the root filesystem")
    parser.add_argument("--arch", required=True, choices=["x86_64", "aarch64"])
    parser.add_argument("--rootfs-tar", type=Path, required=True)
    parser.add_argument("--image-config", type=Path, required=True, help="docker image inspect JSON")
    parser.add_argument("--kernel", type=Path, required=True)
    parser.add_argument("--cmdline", type=Path, required=True)
    parser.add_argument("--init", type=Path, required=True)
    parser.add_argument("--nsm-module", type=Path, help="Only for the stock-kernel control")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    config = json.loads(args.image_config.read_text())[0]
    image_config = config["Config"]
    # This is nitro-cli's command selection, not Docker's ENTRYPOINT + CMD combination.
    command = image_config.get("Cmd") or image_config.get("Entrypoint")
    environment = image_config.get("Env") or []
    assert command and all("\n" not in s and "\0" not in s for s in command + environment)
    cmdline = args.cmdline.read_bytes()
    assert b"\0" not in cmdline, "EIF command line cannot contain NUL"
    # read_bytes/decode preserve trailing newlines; shell $(cat ...) does not.
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        boot = work / "bootstrap"
        customer = work / "customer"
        boot.mkdir()
        (boot / "dev").mkdir()
        shutil.copyfile(args.init, boot / "init")
        (boot / "init").chmod(0o755)
        if args.nsm_module:
            shutil.copyfile(args.nsm_module, boot / "nsm.ko")
            (boot / "nsm.ko").chmod(0o755)
        else:
            assert not (boot / "nsm.ko").exists()
        root = customer / "rootfs"
        root.mkdir(parents=True)
        # Only a trusted docker export is accepted here, never an arbitrary downloaded archive.
        subprocess.run(["tar", "--extract", "--file", str(args.rootfs_tar.resolve()), "--directory", str(root)], check=True)
        for directory in ("dev", "run", "sys", "var", "proc", "tmp"):
            (root / directory).mkdir(exist_ok=True)
            (root / directory).chmod(0o755)
        for name, content in (("hostname", args.hostname + "\n"), ("hosts", "127.0.0.1 localhost\n"), ("resolv.conf", "")):
            (root / "etc" / name).write_text(content)
        (customer / "cmd").write_text("\n".join(command) + "\n")
        (customer / "env").write_text("\n".join(environment) + "\n")
        pack(boot, args.output / "bootstrap.cpio.gz")
        pack(customer, args.output / "rootfs.cpio.gz")
    argv = ["eif_build", "--arch", args.arch, "--kernel", str(args.kernel),
            "--cmdline", cmdline.decode("utf8"), "--ramdisk", str(args.output / "bootstrap.cpio.gz"),
            "--ramdisk", str(args.output / "rootfs.cpio.gz"), "--output", str(args.output / "enclave.eif"),
            "--name", args.name, "--version", args.version, "--build-time", args.build_time]
    completed = subprocess.run(argv, check=True, text=True, stdout=subprocess.PIPE)
    (args.output / "eif-build.txt").write_text(completed.stdout)
    print(completed.stdout)
    measurements = json.loads(completed.stdout[completed.stdout.index("{"):])
    (args.output / "measurements.json").write_text(json.dumps(measurements, indent=2) + "\n")
    inputs = {name: {"file": str(getattr(args, name)), "sha256": sha(getattr(args, name))}
              for name in ("kernel", "cmdline", "init", "rootfs_tar", "image_config")}
    if args.nsm_module:
        inputs["nsm_module"] = {"file": str(args.nsm_module), "sha256": sha(args.nsm_module)}
    manifest = {"arch": args.arch, "inputs": inputs, "image_id": config["Id"], "command": command,
                "name": args.name, "version": args.version, "build_time": args.build_time, "hostname": args.hostname,
                "bootstrap_commit": "f718dea60a9d9bb8b8682fd852ad793912f3c5db",
                "image_format_commit": "5bf1c75115160429a9e1a7575336f77e5808c79a",
                "outputs": {name: sha(args.output / name) for name in ("bootstrap.cpio.gz", "rootfs.cpio.gz", "enclave.eif")}}
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
