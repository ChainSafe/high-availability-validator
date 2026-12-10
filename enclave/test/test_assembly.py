"""Check the shared assembler's application/test boundary without external build tools."""
import contextlib
import importlib.util
import io
import json
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("assemble", Path(__file__).parents[1] / "build/assemble.py")
ASSEMBLE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ASSEMBLE)


class AssemblyTest(unittest.TestCase):
    def run_assembly(self, diagnostic=False, stock=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inputs = {name: root / name for name in ("kernel", "cmdline", "init", "rootfs", "config", "module")}
            for path in inputs.values():
                path.write_bytes(b"fixture")
            inputs["cmdline"].write_bytes(b"console=ttyS0\n\n")
            inputs["config"].write_text(json.dumps([{
                "Id": "sha256:fixture",
                "Config": {"Cmd": ["/app/start", "--tee", "nitro"], "Env": ["MODE=test"]},
            }]))
            output = root / "out"
            name = "nitro-hardware-probe" if diagnostic else "remote-signer"
            hostname = "nitro-probe" if diagnostic else "enclave"
            argv = ["assemble.py", "--arch", "x86_64", "--kernel", str(inputs["kernel"]),
                    "--cmdline", str(inputs["cmdline"]), "--init", str(inputs["init"]),
                    "--rootfs-tar", str(inputs["rootfs"]), "--image-config", str(inputs["config"]),
                    "--output", str(output), "--name", name, "--version", "test-revision",
                    "--build-time", "2026-11-25T00:00:00Z"]
            if diagnostic:
                argv += ["--hostname", hostname]
            if stock:
                argv += ["--nsm-module", str(inputs["module"])]
            archives = {}

            owners = {}

            def capture_archive(directory, target, owner=None):
                owners[target.name] = owner
                archives[target.name] = {
                    str(p.relative_to(directory)): p.read_bytes()
                    for p in directory.rglob("*") if p.is_file()
                }
                target.write_bytes(b"archive fixture")

            def external(command, **kwargs):
                if command[0] == "tar":
                    for flag in ("--numeric-owner", "--same-owner", "--same-permissions"):
                        self.assertIn(flag, command)
                    (Path(command[command.index("--directory") + 1]) / "etc").mkdir()
                elif command[0] == "eif_build":
                    flags = dict(zip(command[1::2], command[2::2]))
                    self.assertEqual(flags["--cmdline"], "console=ttyS0\n\n")
                    self.assertEqual(flags["--name"], name)
                    self.assertEqual(flags["--version"], "test-revision")
                    self.assertEqual(flags["--build-time"], "2026-11-25T00:00:00Z")
                    self.assertEqual(Path(flags["--output"]).name, "enclave.eif")
                    Path(flags["--output"]).write_bytes(b"EIF fixture")
                else:
                    self.fail(f"Unexpected external command: {command[0]}")
                return subprocess.CompletedProcess(command, 0, stdout='{"PCR0": "fixture"}')

            with patch.object(sys, "argv", argv), patch.object(ASSEMBLE, "pack", capture_archive), \
                    patch.object(ASSEMBLE.subprocess, "run", external), \
                    patch.object(ASSEMBLE.os, "geteuid", return_value=0), contextlib.redirect_stdout(io.StringIO()):
                ASSEMBLE.main()
            self.assertEqual(set(archives["bootstrap.cpio.gz"]), {"init", "nsm.ko"} if stock else {"init"})
            # Bootstrap files are root's; application files keep the owners the image declares.
            self.assertEqual(owners, {"bootstrap.cpio.gz": "0:0", "rootfs.cpio.gz": None})
            app = archives["rootfs.cpio.gz"]
            self.assertEqual(app["rootfs/etc/hostname"], (hostname + "\n").encode())
            self.assertEqual(app["cmd"], b"/app/start\n--tee\nnitro\n")
            self.assertEqual(app["env"], b"MODE=test\n")
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertEqual(manifest["name"], name)
            self.assertEqual(manifest["hostname"], hostname)
            self.assertEqual(manifest["outputs"]["enclave.eif"], ASSEMBLE.sha(output / "enclave.eif"))

    def test_application_has_no_diagnostic_defaults_or_module(self):
        self.run_assembly()

    def test_probe_metadata_is_supplied_by_the_caller(self):
        self.run_assembly(diagnostic=True)

    def test_stock_control_includes_only_explicit_module(self):
        self.run_assembly(diagnostic=True, stock=True)

    def test_refuses_to_run_without_root(self):
        argv = ["assemble.py", "--arch", "x86_64", "--kernel", "k", "--cmdline", "c", "--init", "i",
                "--rootfs-tar", "r", "--image-config", "j", "--output", "o", "--name", "n",
                "--version", "v", "--build-time", "t"]
        with patch.object(sys, "argv", argv), patch.object(ASSEMBLE.os, "geteuid", return_value=1000):
            with self.assertRaises(SystemExit) as error:
                ASSEMBLE.main()
        self.assertIn("root", str(error.exception.code))

    def test_measured_tool_pins_match_the_kernel_build(self):
        # One compiler image and one package snapshot for everything in PCR1: kernel and init.
        root = Path(__file__).parents[1]
        kernel = (root / "kernel/Dockerfile").read_text()
        tools = (root / "build/Dockerfile").read_text()
        for name in ("DEBIAN_IMAGE", "DEBIAN_SNAPSHOT"):
            pins = set(re.findall(rf"^ARG {name}=(\S+)$", kernel + "\n" + tools, re.M))
            self.assertEqual(len(pins), 1, f"{name} differs between enclave/kernel and enclave/build")
        self.assertEqual(len(re.findall(r"^ARG DEBIAN_SNAPSHOT=", tools, re.M)), 2)
        expected = (root / "build/init.sha256").read_text().split()
        self.assertEqual(expected[1::2], ["x86_64/init", "aarch64/init"])
        for digest in expected[0::2]:
            self.assertRegex(digest, r"^[0-9a-f]{64}$")
            self.assertNotEqual(digest, "0" * 64, "init.sha256 holds a placeholder")
        self.assertNotIn("apt-get install", re.sub(r"snapshot\.debian\.org[\s\S]*?apt-get install", "", tools),
                         "a package install without the dated snapshot")

    def test_metadata_must_be_explicit(self):
        with patch.object(sys, "argv", ["assemble.py"]), contextlib.redirect_stderr(io.StringIO()) as stderr:
            with self.assertRaises(SystemExit) as error:
                ASSEMBLE.main()
        self.assertEqual(error.exception.code, 2)
        for flag in ("--name", "--version", "--build-time"):
            self.assertIn(flag, stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
