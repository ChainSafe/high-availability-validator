"""Exercise the real Ansible preflight using a fake AWS CLI; no AWS calls."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).parents[1]


class CallerGate(unittest.TestCase):
    def test_single_host_is_restricted_to_its_own_entry_point(self):
        with tempfile.TemporaryDirectory() as directory:
            aws = Path(directory) / "aws"
            aws.write_text("#!/usr/bin/env python3\nimport json\nprint(json.dumps({'Arn':'arn:aws:iam::123456789012:root'}))\n")
            aws.chmod(0o755)
            environment = dict(os.environ, PATH=directory + os.pathsep + os.environ["PATH"])
            cases = [
                ("tests/single-host-preflight.yml", [], True),
                ("tests/single-host-preflight.yml", ["-e", "deployment_kind=production"], False),
                ("bootstrap.yml", ["--check"], False),
            ]
            for playbook, extra, allowed in cases:
                with self.subTest(playbook=playbook, extra=extra):
                    result = subprocess.run(
                        ["ansible-playbook", "-i", "tests/single-host-inventory.yml", playbook, *extra],
                        cwd=ROOT, env=environment, text=True, capture_output=True,
                    )
                    self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)

    def test_status_playbook_uses_only_pinned_command_calls(self):
        with tempfile.TemporaryDirectory() as directory:
            aws = Path(directory) / "aws"
            aws.write_text('''#!/usr/bin/env python3
import json, sys
args = sys.argv[1:]
if args[:2] == ["sts", "get-caller-identity"]:
    print(json.dumps({"Arn": "arn:aws:sts::123456789012:assumed-role/Maintenance/session"}))
elif args[:2] == ["ssm", "send-command"]:
    assert args[args.index("--document-version") + 1] == "1"
    assert args[args.index("--document-hash") + 1] == "a" * 64
    assert "--instance-ids" in args and "--parameters" not in args
    print(json.dumps({"Command": {"CommandId": "test-command"}}))
elif args[:2] == ["ssm", "get-command-invocation"]:
    print(json.dumps({"Status": "Success", "StandardOutputContent": "ActiveState=active"}))
else:
    sys.exit("Unexpected AWS operation: " + repr(args))
''')
            aws.chmod(0o755)
            environment = dict(os.environ, PATH=directory + os.pathsep + os.environ["PATH"])
            result = subprocess.run(
                ["ansible-playbook", "-i", "tests/inventory.yml", "playbooks/maintenance-status.yml", "-e", json.dumps({
                    "maintenance_role_arn": "arn:aws:iam::123456789012:role/Maintenance",
                    "maintenance_document_name": "test-host-status-aaaaaaaaaaaa",
                    "maintenance_document_sha256": "a" * 64,
                    "ansible_aws_ssm_region": "us-east-2",
                })], cwd=ROOT, env=environment, text=True, capture_output=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_authorization_matrix(self):
        cases = [
            ("arn:aws:iam::123456789012:root", "InfrastructureAdmin", True, True),
            ("arn:aws:sts::123456789012:assumed-role/InfrastructureAdmin/session", "InfrastructureAdmin", True, True),
            ("arn:aws:sts::999999999999:assumed-role/InfrastructureAdmin/session", "InfrastructureAdmin", True, False),
            ("arn:aws:sts::123456789012:assumed-role/DevOps/session", "InfrastructureAdmin", True, False),
            ("arn:aws:iam::123456789012:root", "Maintenance", False, False),
            ("arn:aws:sts::123456789012:assumed-role/InfrastructureAdmin/session", "Maintenance", False, False),
            ("arn:aws:sts::123456789012:assumed-role/Maintenance/session", "Maintenance", False, True),
        ]
        with tempfile.TemporaryDirectory() as directory:
            aws = Path(directory) / "aws"
            aws.write_text("#!/usr/bin/env python3\nimport os,json\nprint(json.dumps({'Arn':os.environ['TEST_CALLER_ARN']}))\n")
            aws.chmod(0o755)
            for arn, role, allow_root, allowed in cases:
                with self.subTest(arn=arn, role=role):
                    environment = dict(os.environ, PATH=directory + os.pathsep + os.environ["PATH"], TEST_CALLER_ARN=arn)
                    result = subprocess.run(
                        ["ansible-playbook", "-i", "localhost,", "tests/caller.yml", "-e", json.dumps({
                            "expected_role_arn": "arn:aws:iam::123456789012:role/" + role,
                            "allow_account_root": allow_root,
                        })], cwd=ROOT, env=environment, text=True, capture_output=True,
                    )
                    self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
