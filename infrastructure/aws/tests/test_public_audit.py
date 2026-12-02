"""Public evidence retains lifecycle identities without publishing account/operator details."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("audit", Path(__file__).parents[1] / "audit.py")
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class PublicAudit(unittest.TestCase):
    def test_identifying_fields_are_redacted_and_resource_history_stays_correlatable(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = Path(directory) / "terraform.tfvars.json"
            role = "arn:aws:iam::123456789012:role/AWSReservedSSO_Admin_deadbeef"
            settings.write_text(json.dumps({"state_bucket_name": "private-state-name", "bootstrap_admin_role_arn": role}))
            source = ("account=123456789012; 123456789012.dkr.ecr.us-east-2.amazonaws.com/image; "
                      "s3://private-state-name/bootstrap/state; " + role + "; "
                      "operator@example.test-session-unique; AKIAABCDEFGHIJKLMNOP; "
                      "https://test-abcdef.elb.us-east-2.amazonaws.com; 198.51.100.8; "
                      "/Users/operator/dev/results; profile=private-stage; i-0123456789abcdef0")
            with patch.object(audit, "SETTINGS", settings), patch.dict(os.environ, AWS_PROFILE="private-stage"):
                redacted = audit.public_text(source)
                for forbidden in ["123456789012", "private-state-name", "AWSReservedSSO", "operator@example.test",
                                  "AKIAABCDEFGHIJKLMNOP", "test-abcdef", "198.51.100.8", "/Users/operator", "private-stage"]:
                    self.assertNotIn(forbidden, redacted)
                for retained in ["session-unique", "i-0123456789abcdef0", "bootstrap/state", "ACCOUNT_ID_REDACTED"]:
                    self.assertIn(retained, redacted)
                self.assertEqual(audit.public_text(source), redacted)
                self.assertEqual(audit.public_text(redacted), redacted)

    def test_structured_evidence_preserves_metrics_and_digests(self):
        original = {"account": "123456789012", "successes": 352, "cleanup": True,
                    "images": ["sha256:" + "a1" * 32], "latency": {"p95": 135.0}}
        result = audit.public_value(original)
        self.assertEqual(result["account"], "ACCOUNT_ID_REDACTED")
        self.assertEqual({k: v for k, v in result.items() if k != "account"},
                         {k: v for k, v in original.items() if k != "account"})
        self.assertEqual(original["account"], "123456789012")

    def test_private_journal_and_snapshots_are_protected_and_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            log = directory / "private" / "resource-log.jsonl"
            audit.private_append(log, '{"action":"create"}\n')
            audit.private_append(log, '{"action":"delete"}\n')
            self.assertEqual(log.stat().st_mode & 0o777, 0o600)
            self.assertEqual(len(log.read_text().splitlines()), 2)
            public = directory / "evidence.json"
            public.write_text('{"account":"123456789012"}')
            with patch.object(audit, "PRIVATE", directory / "private"):
                first = audit.snapshot(public)
                self.assertEqual(audit.snapshot(public), first)
                copies = list((directory / "private/audit-originals").iterdir())
                self.assertEqual(len(copies), 1)
                self.assertEqual(copies[0].read_bytes(), first)
                self.assertEqual(copies[0].stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
