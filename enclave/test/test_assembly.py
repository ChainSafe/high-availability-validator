"""Check the shared assembler's application/test boundary without external build tools."""
import contextlib
import importlib.util
import io
import json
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

            def capture_archive(directory, target):
                archives[target.name] = {
                    str(p.relative_to(directory)): p.read_bytes()
                    for p in directory.rglob("*") if p.is_file()
                }
                target.write_bytes(b"archive fixture")

            def external(command, **kwargs):
                if command[0] == "tar":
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
                    patch.object(ASSEMBLE.subprocess, "run", external), contextlib.redirect_stdout(io.StringIO()):
                ASSEMBLE.main()
            self.assertEqual(set(archives["bootstrap.cpio.gz"]), {"init", "nsm.ko"} if stock else {"init"})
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

    def test_metadata_must_be_explicit(self):
        with patch.object(sys, "argv", ["assemble.py"]), contextlib.redirect_stderr(io.StringIO()) as stderr:
            with self.assertRaises(SystemExit) as error:
                ASSEMBLE.main()
        self.assertEqual(error.exception.code, 2)
        for flag in ("--name", "--version", "--build-time"):
            self.assertIn(flag, stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
