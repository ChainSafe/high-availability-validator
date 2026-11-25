#!/usr/bin/env python3
"""Finish KMS, second-boot, crash cleanup and comparison checks on one parent.

Run after qualify-boot.sh custom. Inputs contain only public test-key metadata
and ciphertext. Each independent failure is recorded before continuing.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    inputs = json.loads(args.inputs.read_text())
    evidence = args.evidence.resolve()
    scripts = Path("enclave/hardware")
    out = scripts / "out"
    python = "/opt/nitro-hw/venv/bin/python"

    def record(directory, name, command, timeout=180):
        directory.mkdir(parents=True, exist_ok=True)
        try:
            result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
            code, output = result.returncode, result.stdout
        except subprocess.TimeoutExpired as error:
            code, output = 124, (error.stdout or b"") + b"\nController timeout\n"
        (directory / (name + ".log")).write_bytes(output)
        (directory / (name + ".exit")).write_text(str(code) + "\n")
        print(name, code, flush=True)
        return code == 0

    def cleanup(directory, action="stop"):
        record(directory, "lifecycle-" + action, [sys.executable, str(scripts / "launch.py"), action,
                                               "--output", str(directory)], 45)
        remaining = json.loads(subprocess.check_output(["nitro-cli", "describe-enclaves"]))
        (directory / "remaining-before-cleanup.json").write_text(json.dumps(remaining, indent=2) + "\n")
        # These parents are dedicated to this run. Preserve the failure before cleanup.
        for enclave in remaining:
            record(directory, "forced-termination", ["nitro-cli", "terminate-enclave", "--enclave-id", enclave["EnclaveID"]])

    def start(variant, name, debug=False):
        directory = evidence / name
        command = [sys.executable, str(scripts / "launch.py"), "start", "--eif", str(out / variant / "probe.eif"),
                   "--parent", str(out / "parent"), "--output", str(directory)]
        if debug:
            command.append("--debug")
        # launch.py creates its directory itself.
        ok = record(evidence, name + "-launch", command, 180)
        if ok:
            nonce = os.urandom(32).hex()
            (directory / "nonce.txt").write_text(nonce + "\n")
            record(directory, "baseline", [sys.executable, str(scripts / "parent-checks.py"), "baseline",
                                          "--nonce", nonce, "--output", str(directory)])
            measurements = out / variant / "measurements.json"
            if debug:
                measurements = directory / "zero-measurements.json"
                measurements.write_text(json.dumps({"PCR" + str(i): "00" * 48 for i in range(3)}) + "\n")
            record(directory, "attestation-verification", [python, str(scripts / "verify-attestation.py"),
                   "--attestation", str(directory / "attestation.json"), "--root", str(scripts / "nitro-root.pem"),
                   "--measurements", str(measurements), "--nonce", nonce])
        return directory, ok

    def kms(directory, measurements, denied=False):
        command = [python, str(scripts / "kms-parent.py"), "--key", inputs["keyArn"],
                   "--parent-role", inputs["parentRole"], "--root", str(scripts / "nitro-root.pem"),
                   "--measurements", str(measurements), "--ciphertext", inputs["ciphertext"],
                   "--expected-sha256", inputs["expectedSha256"], "--output", str(directory / "kms")]
        if denied:
            command.append("--expect-denied")
        record(directory, "kms-release", command)

    first = evidence / "custom-1"
    record(first, "saturation-retry", [sys.executable, str(scripts / "parent-checks.py"), "saturation",
           "--seconds", "30", "--output", str(first / "saturation-retry")], 120)
    kms(first, out / "custom/measurements.json")
    cleanup(first)

    second, ready = start("custom", "custom-2")
    cleanup(second, "kill" if ready else "stop")

    changed, ready = start("changed", "changed-1")
    if ready:
        kms(changed, out / "changed/measurements.json", True)
    cleanup(changed)

    debug, ready = start("custom", "debug-1", True)
    if ready:
        enclaves = json.loads((debug / "enclaves.json").read_text())
        record(debug, "console", ["timeout", "15", "nitro-cli", "console", "--enclave-id", enclaves[0]["EnclaveID"]], 20)
        kms(debug, debug / "zero-measurements.json", True)
    cleanup(debug)

    if os.uname().machine == "aarch64":
        offset, ready = start("offset-zero", "offset-zero-1")
        cleanup(offset)
        if not ready:
            diagnostic, _ = start("offset-zero", "offset-zero-debug", True)
            enclaves = json.loads(subprocess.check_output(["nitro-cli", "describe-enclaves"]))
            if enclaves:
                record(diagnostic, "console", ["timeout", "15", "nitro-cli", "console", "--enclave-id", enclaves[0]["EnclaveID"]], 20)
            cleanup(diagnostic)
    record(evidence, "final-enclaves", ["nitro-cli", "describe-enclaves"])
    control, ready = start("control", "control-2")
    if ready:
        record(control, "saturation", [sys.executable, str(scripts / "parent-checks.py"), "saturation",
               "--seconds", "30", "--output", str(control)], 120)
    cleanup(control)
    record(evidence, "final-enclaves", ["nitro-cli", "describe-enclaves"])


if __name__ == "__main__":
    main()
