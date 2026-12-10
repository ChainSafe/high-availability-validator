#!/usr/bin/env python3
"""Start/stop the real forwarder, preserving its exit status across SSM commands."""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
import urllib.request


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "supervise", "stop", "kill"])
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--eif", type=Path)
    parser.add_argument("--parent", type=Path)
    parser.add_argument("--debug", action="store_true", help="Diagnostic boot and KMS negative test only")
    args = parser.parse_args()
    directory = args.output.resolve()
    if args.action == "start":
        assert args.eif and args.parent
        assert json.loads(subprocess.check_output(["nitro-cli", "describe-enclaves"])) == []
        assert args.eif.stat().st_size * 4 <= 4096 * 1024 * 1024, "EIF exceeds memory allowance"
        directory.mkdir(parents=True, exist_ok=False)
        command = [str(args.parent.resolve() / "bin/remote-signer"), "start", "--tee", "nitro", "--probe",
                   "--nitro.eif", str(args.eif.resolve()), "--nitro.memory", "4096", "--nitro.cpus", "2",
                   "--nitro.cid", "16", "--port", "9000", "--nitro.credentials", "none"]
        save(directory / "launch.json", {"command": command, "debug": args.debug, "startedMs": int(time.time() * 1000)})
        subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "supervise", "--output", str(directory)],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        deadline = time.monotonic() + 150
        ready = False
        while time.monotonic() < deadline:
            if (directory / "exit.json").exists():
                break
            try:
                with urllib.request.urlopen("http://127.0.0.1:9000/", timeout=1) as response:
                    info = json.load(response)
                save(directory / "forwarded-info.json", info)
                ready = True
                break
            except (OSError, ValueError):
                time.sleep(1)
        save(directory / "enclaves.json", json.loads(subprocess.check_output(["nitro-cli", "describe-enclaves"])))
        save(directory / "boot.json", {"ready": ready, "observedMs": int(time.time() * 1000)})
        print(json.dumps({"ready": ready, "output": str(directory)}))
        if not ready:
            print((directory / "forwarder.log").read_text()[-12000:])
            raise SystemExit(1)
    elif args.action == "supervise":
        launch = json.loads((directory / "launch.json").read_text())
        environment = dict(os.environ)
        if launch["debug"]:
            shim = directory / "bin"
            shim.mkdir()
            wrapper = shim / "nitro-cli"
            wrapper.write_text('#!/bin/sh\nif [ "$1" = run-enclave ]; then\n exec /usr/bin/nitro-cli "$@" --debug-mode\nfi\nexec /usr/bin/nitro-cli "$@"\n')
            wrapper.chmod(0o755)
            environment["PATH"] = str(shim) + os.pathsep + environment["PATH"]
        with (directory / "forwarder.log").open("w") as log:
            child = subprocess.Popen(launch["command"], stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                     env=environment, start_new_session=True)
            (directory / "pid").write_text(str(child.pid))
            code = child.wait()
        save(directory / "exit.json", {"code": code, "exitedMs": int(time.time() * 1000)})
    else:
        pid = int((directory / "pid").read_text())
        # Protect against stale PID reuse before signalling a process.
        cmdline = Path(f"/proc/{pid}/cmdline").read_bytes()
        assert b"remote-signer" in cmdline and b"--probe" in cmdline
        started = time.monotonic()
        os.kill(pid, signal.SIGINT if args.action == "stop" else signal.SIGKILL)
        deadline = started + 20
        while not (directory / "exit.json").exists() and time.monotonic() < deadline:
            time.sleep(0.2)
        if args.action == "kill":
            time.sleep(10)
        enclaves = json.loads(subprocess.check_output(["nitro-cli", "describe-enclaves"]))
        result = {"signal": args.action, "elapsedS": time.monotonic() - started, "enclaves": enclaves,
                  "exit": json.loads((directory / "exit.json").read_text()) if (directory / "exit.json").exists() else None}
        save(directory / "shutdown.json", result)
        print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
