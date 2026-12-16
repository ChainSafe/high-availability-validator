"""Real certificate/SCRAM preparation with a fake Secrets Manager boundary; never calls AWS."""
import copy
import importlib.util
import json
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ADMIN = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("runtime", ADMIN / "prepare-runtime.py")
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)
INVENTORY = {"all": {
    "vars": {
        "deployment_kind": "single-colocated-postgres-signer", "deployment_name": "test-signer-check",
        "admin_secret_arn": "arn:aws:secretsmanager:us-east-2:123456789012:secret:test-signer-check/postgres/admin-abcdef",
    },
    "children": {"managed_hosts": {"children": {
        "postgres": {"hosts": {"test-signer": {"private_ip": "10.77.0.10", "availability_zone": "us-east-2a", "ansible_aws_ssm_region": "us-east-2"}}},
        "signers": {"hosts": {"test-signer": {}}},
    }}},
}}


class RuntimePreparation(unittest.TestCase):
    def test_scram_vector_authenticated_against_postgresql_17(self):
        # This verifier was installed in PostgreSQL 17.6 and authenticated over SCRAM TCP.
        expected = ("SCRAM-SHA-256$4096:AAECAwQFBgcICQoLDA0ODw==$"
                    "+hP8aI1G++yLVmb2QjYRQBXsqrmjX3bJYg+wAMn9JOQ=:"
                    "B/u1Da5Zf9NTAux69g6Tt2yX37Kos3ifWzgl2fMT2vs=")
        self.assertEqual(runtime.scram("test-only-admin-password", bytes(range(16))), expected)
        self.assertFalse(runtime.verify_scram("wrong-password", expected))

    def setUp(self):
        self.secret = None
        self.puts = 0
        self.calls = []
        self.caller = "arn:aws:iam::123456789012:root"

    def aws(self, *args, region):
        self.assertEqual(region, "us-east-2")
        self.calls.append(args[:2])
        if args[:2] == ("sts", "get-caller-identity"):
            return {"Arn": self.caller}
        if args[1] == "describe-secret":
            return {"VersionIdsToStages": {"version": ["AWSCURRENT"]} if self.secret else {}}
        if args[1] == "put-secret-value":
            path = Path(args[args.index("--secret-string") + 1].removeprefix("file://"))
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.secret = json.loads(path.read_text())
            self.puts += 1
            return {}
        if args[1] == "get-secret-value":
            return {"SecretString": json.dumps(self.secret)}
        self.fail(args)

    def test_real_certificates_and_unchanged_rerun(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(runtime, "aws", self.aws):
            destination = Path(directory) / "runtime"
            self.assertTrue(runtime.prepare(INVENTORY, destination))
            before = {p.relative_to(destination): p.read_bytes() for p in destination.rglob("*") if p.is_file()}
            self.assertFalse(runtime.prepare(INVENTORY, destination))
            self.assertEqual(before, {p.relative_to(destination): p.read_bytes() for p in destination.rglob("*") if p.is_file()})
            self.assertEqual(self.puts, 1)
            self.assertFalse(list(Path(directory).glob(".admin-secret-*")))
            for content in before.values():
                self.assertNotIn(self.secret["password"].encode(), content)
            node = destination / "test-signer"
            self.assertTrue(runtime.verify_scram(self.secret["password"], (node / "admin-password.scram").read_text().strip()))
            for purpose in ("sslserver", "sslclient"):
                result = subprocess.run(["openssl", "verify", "-CAfile", str(node / "tls/ca.crt"),
                                "-purpose", purpose, "-verify_ip", "10.77.0.10", str(node / "tls/node.crt")],
                               capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
            for path in destination.rglob("*"):
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o700 if path.is_dir() else 0o600)

    def test_nonroot_rejected_before_secret_access(self):
        self.caller = "arn:aws:sts::123456789012:assumed-role/InfrastructureAdmin/test"
        with tempfile.TemporaryDirectory() as directory, patch.object(runtime, "aws", self.aws):
            with self.assertRaisesRegex(ValueError, "root"):
                runtime.prepare(INVENTORY, Path(directory) / "runtime")
        self.assertEqual(self.calls, [("sts", "get-caller-identity")])

    def test_inventory_cannot_select_a_different_deployment_secret(self):
        inventory = copy.deepcopy(INVENTORY)
        inventory["all"]["vars"]["admin_secret_arn"] = "arn:aws:secretsmanager:us-east-2:123456789012:secret:production/postgres/admin-abcdef"
        with patch.object(runtime, "aws", self.aws), self.assertRaises(ValueError):
            runtime.inventory_contract(inventory)
        self.assertEqual(self.calls, [])

    def test_changed_secret_does_not_rotate_host_material(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(runtime, "aws", self.aws):
            destination = Path(directory) / "runtime"
            runtime.prepare(INVENTORY, destination)
            before = (destination / "test-signer/admin-password.scram").read_bytes()
            self.secret["password"] = "changed-test-password-that-must-not-be-installed"
            with self.assertRaisesRegex(ValueError, "refusing rotation"):
                runtime.prepare(INVENTORY, destination)
            self.assertEqual(before, (destination / "test-signer/admin-password.scram").read_bytes())
            self.assertEqual(self.puts, 1)

    def test_incomplete_runtime_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(runtime, "aws", self.aws):
            destination = Path(directory) / "runtime"
            runtime.prepare(INVENTORY, destination)
            (destination / "test-signer/tls/node.key").unlink()
            with self.assertRaisesRegex(ValueError, "incomplete"):
                runtime.prepare(INVENTORY, destination)
            self.assertEqual(self.puts, 1)


if __name__ == "__main__":
    unittest.main()
