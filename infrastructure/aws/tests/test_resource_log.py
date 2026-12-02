"""Exercise the append-only journal with fake Terraform events, never AWS."""
import contextlib
import datetime
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("journal", Path(__file__).parents[1] / "log-terraform.py")
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)


class ResourceLog(unittest.TestCase):
    def test_public_journal_redacts_account_but_preserves_every_event_privately(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            log = root / "RESOURCE-LOG.md"
            with patch.object(journal, "ROOT", root), patch.object(journal, "LOG", log):
                for action in ["create", "delete"]:
                    journal.append("test", action, "KMS key", "arn:aws:kms:us-east-2:123456789012:key/example")
            public = log.read_text()
            self.assertEqual(len(public.splitlines()), 2)
            self.assertNotIn("123456789012", public)
            self.assertIn("ACCOUNT_ID_REDACTED:key/example", public)
            private = [json.loads(line) for line in (root / ".local/resource-log.jsonl").read_text().splitlines()]
            self.assertEqual([entry["action"] for entry in private], ["create", "delete"])
            self.assertTrue(all("123456789012" in entry["identity"] for entry in private))

    def test_backend_versions_include_deleted_locks_but_not_neighbors_or_old_versions(self):
        started = datetime.datetime(2026, 1, 2, tzinfo=datetime.timezone.utc)
        key = "deployments/test.tfstate"
        def version(name, version_id, modified=started):
            return {"Key": name, "VersionId": version_id, "LastModified": modified.isoformat()}
        with tempfile.TemporaryDirectory() as directory:
            metadata = Path(directory) / "terraform.tfstate"
            metadata.write_text(json.dumps({"backend": {"type": "s3", "config": {
                "bucket": "test-state", "key": key, "region": "us-east-2",
                "secret_key": "NEVER-LOG-THIS"}}}))
            with patch.dict(os.environ, AWS_PROFILE="test-only", TF_DATA_DIR=directory, TF_WORKSPACE="default"), \
                 patch.object(journal, "append") as append, \
                 patch.object(journal.subprocess, "check_output", return_value=json.dumps({
                     "Versions": [version(key, "new-state"), version(key + ".tflock", "lock"),
                                  version(key + ".neighbor", "unrelated"),
                                  version(key, "old-state", started - datetime.timedelta(seconds=1))],
                     "DeleteMarkers": [version(key + ".tflock", "released-lock")]
                 })):
                journal.record_backend_objects("test", started)
                self.assertEqual(append.call_count, 3)
                recorded = str(append.call_args_list)
                for expected in ["new-state", "lock", "released-lock", "older versions retained"]:
                    self.assertIn(expected, recorded)
                for forbidden in ["NEVER-LOG-THIS", "unrelated", "old-state"]:
                    self.assertNotIn(forbidden, recorded)

    def test_new_aws_managed_key_is_logged_once_and_retained_on_destroy(self):
        arn = "arn:aws:kms:us-east-2:123456789012:key/test"
        disk = {"type": "aws_ebs_volume", "values": {"kms_key_id": arn}}
        host = {"type": "aws_instance", "values": {"root_block_device": [{"kms_key_id": arn}]}}
        created = datetime.datetime(2026, 1, 2, tzinfo=datetime.timezone.utc)
        with patch.dict(os.environ, AWS_PROFILE="test-only"), patch.object(journal, "append") as append, \
             patch.object(journal.subprocess, "check_output", side_effect=[
                 json.dumps({"KeyMetadata": {"Arn": arn, "KeyManager": "AWS", "CreationDate": created.isoformat()}}),
                 json.dumps({"Aliases": [{"AliasArn": "arn:aws:kms:us-east-2:123456789012:alias/aws/ebs"}]})
             ]) as query:
            journal.record_implicit_keys("test", [], [disk, host], created)
            self.assertEqual(append.call_count, 2)
            self.assertEqual(query.call_count, 2)
            journal.record_implicit_keys("test", [disk, host], [], created)
            self.assertEqual(append.call_count, 2)
            self.assertEqual(query.call_count, 2)

    def test_preexisting_key_is_not_reported_as_created(self):
        created = datetime.datetime(2026, 1, 2, tzinfo=datetime.timezone.utc)
        resource = {"type": "aws_ebs_volume", "values": {"kms_key_id": "arn:aws:kms:us-east-2:123456789012:key/test"}}
        with patch.dict(os.environ, AWS_PROFILE="test-only"), patch.object(journal, "append") as append, \
             patch.object(journal.subprocess, "check_output", return_value=json.dumps({
                 "KeyMetadata": {"KeyManager": "AWS", "CreationDate": created.isoformat()}
             })):
            journal.record_implicit_keys("test", [], [resource], created + datetime.timedelta(seconds=1))
            append.assert_not_called()

    def test_creation_failure_and_deletion_preserve_history_without_secrets(self):
        resource = {"address": "aws_instance.host", "type": "aws_instance", "mode": "managed", "values": {
            "id": "i-test", "root_block_device": [{"volume_id": "vol-test"}],
            "primary_network_interface_id": "eni-test", "secret": "NEVER-LOG-THIS"}}
        full = {"values": {"root_module": {"resources": [resource]}}}
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            admin = directory / "deployments" / "test-fixture" / "admin"
            admin.mkdir(parents=True)
            plan = admin / "saved.tfplan"
            plan.touch()
            log = directory / "RESOURCE-LOG.md"
            log.write_text("existing history\n")
            for action, before, after, result in [("create", {}, full, 1), ("delete", full, {}, 0)]:
                event = {"type": "apply_complete", "hook": {"resource": {"addr": resource["address"]},
                    "action": action, "id_value": "i-test" if action == "create" else ""}}
                class Process:
                    stdout = io.StringIO(json.dumps(event) + "\n")
                    def wait(self):
                        return result
                with patch.object(journal, "ROOT", directory), patch.object(journal, "LOG", log), \
                     patch.object(journal.sys, "argv", ["log-terraform.py", str(plan)]), \
                     patch.dict(os.environ, AWS_PROFILE="test-only"), \
                     patch.object(journal.Path, "cwd", return_value=admin), \
                     patch.object(journal.subprocess, "check_output", side_effect=[
                         json.dumps({"Account": "123456789012"}), json.dumps(before), json.dumps(after)]), \
                     patch.object(journal.subprocess, "Popen", return_value=Process()), \
                     contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(journal.main(), result)
            content = log.read_text()
            self.assertTrue(content.startswith("existing history\n"))
            for value in ["create", "delete", "i-test", "vol-test", "eni-test", "exit=1", "exit=0"]:
                self.assertIn(value, content)
            self.assertNotIn("NEVER-LOG-THIS", content)


if __name__ == "__main__":
    unittest.main()
