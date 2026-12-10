"""Run the real signer test preflight; all AWS identities and inventory are fixtures."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).parents[1]


def inventory(kind):
    hosts = {}
    for i, suffix in enumerate("abc" if kind.startswith("ha-") else "a"):
        hosts["signer-" + suffix] = {
            "ansible_host": "i-" + str(i + 1).zfill(17),
            "private_ip": "10.78.%s.10" % i,
            "availability_zone": "us-east-2" + suffix,
            "ansible_aws_ssm_region": "us-east-2",
            "data_volume_id": "vol-00000000000000001" if kind == "single-file-signer" else None,
        }
    return {"all": {"vars": {
        "deployment_kind": kind, "deployment_name": "test-signer",
        "expected_deployment_kind": kind,
        "bootstrap_admin_role_arn": "arn:aws:iam::123456789012:role/InfrastructureAdmin",
        "ansible_aws_ssm_bucket_name": "test-only",
    }, "children": {"managed_hosts": {"children": {"signers": {"hosts": hosts}}}}}}


class TestSignerProfiles(unittest.TestCase):
    def test_profiles_and_rejections(self):
        cases = [(inventory(kind), True) for kind in ["single-file-signer", "single-dynamodb-signer", "ha-dynamodb-signer"]]
        host_trusted = inventory("ha-dynamodb-signer")
        host_trusted["all"]["vars"]["signer_tee"] = "none"
        cases.append((host_trusted, True))
        other_region = inventory("ha-dynamodb-signer")
        for suffix, host in zip("bcd", other_region["all"]["children"]["managed_hosts"]["children"]["signers"]["hosts"].values()):
            host["ansible_aws_ssm_region"] = "eu-west-1"
            host["availability_zone"] = "eu-west-1" + suffix
        cases.append((other_region, True))
        invalid_mode = inventory("ha-dynamodb-signer")
        invalid_mode["all"]["vars"]["signer_tee"] = "invalid"
        cases.append((invalid_mode, False))
        file_nitro = inventory("single-file-signer")
        file_nitro["all"]["vars"]["signer_tee"] = "nitro"
        cases.append((file_nitro, False))
        wrong_entry = inventory("single-file-signer")
        wrong_entry["all"]["vars"]["expected_deployment_kind"] = "single-dynamodb-signer"
        cases.append((wrong_entry, False))
        wrong_az = inventory("ha-dynamodb-signer")
        wrong_az["all"]["children"]["managed_hosts"]["children"]["signers"]["hosts"]["signer-c"]["availability_zone"] = "us-east-2a"
        cases.append((wrong_az, False))
        duplicate_host = copy.deepcopy(cases[2][0])
        hosts = duplicate_host["all"]["children"]["managed_hosts"]["children"]["signers"]["hosts"]
        hosts["signer-c"]["ansible_host"] = hosts["signer-a"]["ansible_host"]
        cases.append((duplicate_host, False))
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            aws = directory / "aws"
            aws.write_text("#!/usr/bin/env python3\nimport json\nprint(json.dumps({'Arn':'arn:aws:iam::123456789012:root'}))\n")
            aws.chmod(0o755)
            playbook = directory / "preflight.yml"
            playbook.write_text("- hosts: localhost\n  connection: local\n  gather_facts: false\n  tasks:\n    - ansible.builtin.import_tasks: " + str(ROOT / "tasks/test-signer-preflight.yml") + "\n")
            environment = dict(os.environ, PATH=str(directory) + os.pathsep + os.environ["PATH"])
            for index, (data, allowed) in enumerate(cases):
                with self.subTest(index=index):
                    inv = directory / "inventory.json"
                    inv.write_text(json.dumps(data))
                    result = subprocess.run(["ansible-playbook", "-i", str(inv), str(playbook)], cwd=ROOT, env=environment, text=True, capture_output=True)
                    self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
