#!/usr/bin/env python3
"""Apply a saved Terraform plan and append cloud lifecycle events; never erase log history."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys

def log_path():
    value = os.environ.get("AWS_RESOURCE_LOG")
    if not value or not Path(value).is_absolute():
        raise ValueError("Set AWS_RESOURCE_LOG to an absolute private JSONL file path")
    return Path(value)


def append(deployment, action, resource, identity):
    """Append resource identifiers only; never pass state, secrets, or raw command output."""
    path = log_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    record = {"time": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
              "deployment": deployment, "action": action, "resource": resource, "identity": identity}
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "a") as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(json.dumps(record) + "\n")
        output.flush()
        os.fsync(output.fileno())


def resources(state):
    def walk(module):
        for resource in module.get("resources", []):
            if resource.get("mode") == "managed":
                yield resource
        for child in module.get("child_modules", []):
            yield from walk(child)
    return list(walk(state.get("values", {}).get("root_module", {})))


def companions(resource):
    values = resource["values"]
    if resource["type"] == "aws_instance":
        for disk in values.get("root_block_device", []):
            if disk.get("volume_id"):
                yield "root EBS volume", disk["volume_id"]
        if values.get("primary_network_interface_id"):
            yield "primary network interface", values["primary_network_interface_id"]
    if resource["type"] == "aws_vpc":
        for field in ["default_network_acl_id", "default_route_table_id", "default_security_group_id"]:
            if values.get(field):
                yield field, values[field]


def ebs_keys(state_resources):
    keys = set()
    for resource in state_resources:
        values = resource["values"]
        disks = [values] if resource["type"] == "aws_ebs_volume" else (
            values.get("root_block_device", []) if resource["type"] == "aws_instance" else [])
        for disk in disks:
            if disk.get("kms_key_id"):
                keys.add(disk["kms_key_id"])
    return keys


def record_implicit_keys(deployment, before, after, started):
    # First use of encrypted EBS can create alias/aws/ebs outside Terraform state.
    # These keys persist after their disks are deleted; never report a companion deletion.
    for key in sorted(ebs_keys(after) - ebs_keys(before)):
        region = key.split(":")[3]
        def query(*arguments):
            return json.loads(subprocess.check_output([
                "aws", "kms", *arguments,
                "--region", region, "--output", "json"
            ], text=True, timeout=60))
        metadata = query("describe-key", "--key-id", key)["KeyMetadata"]
        created = datetime.datetime.fromisoformat(metadata["CreationDate"].replace("Z", "+00:00"))
        if metadata["KeyManager"] != "AWS" or created < started:
            continue
        append(deployment, "create implicitly by AWS", "AWS-managed EBS KMS key",
               f"{metadata['Arn']}; created={metadata['CreationDate']}; retained, not customer-deletable")
        # Only aliases of this one key; unrelated account aliases are never logged.
        aliases = query("list-aliases", "--key-id", key)["Aliases"]
        for alias in aliases:
            append(deployment, "create implicitly by AWS", "AWS-managed EBS KMS alias",
                   f"{alias['AliasArn']}; retained with AWS-managed key")


def main():
    assert len(sys.argv) == 2, "Usage: log-terraform.py saved.tfplan (from any initialized Terraform root)"
    log_path()  # Fail before any mutation when no journal destination was selected.
    assert Path(sys.argv[1]).is_file(), "Supply a previously reviewed saved plan"
    terraform = os.environ.get("TERRAFORM", "terraform")
    deployment = os.environ.get("AWS_DEPLOYMENT_NAME", Path.cwd().name)
    identity = json.loads(subprocess.check_output([
        "aws", "sts", "get-caller-identity", "--output", "json"
    ], text=True))
    before = resources(json.loads(subprocess.check_output([terraform, "show", "-json"], text=True)))
    previous = {resource["address"]: resource for resource in before}
    started = datetime.datetime.now(datetime.timezone.utc)
    append(deployment, "begin", "Terraform saved plan", f"account={identity['Account']}; plan={Path(sys.argv[1]).name}")
    # Do not write full state, Terraform outputs, or diagnostic details into the resource journal.
    completed = set()
    process = subprocess.Popen([terraform, "apply", "-json", "-input=false", sys.argv[1]], stdout=subprocess.PIPE, text=True)
    try:
        for line in process.stdout:
            event = json.loads(line)
            print(event.get("@message", event["type"]), flush=True)
            if event["type"] == "apply_complete":
                hook = event["hook"]
                address = hook["resource"]["addr"]
                action = hook["action"]
                old = previous.get(address, {})
                resource_id = hook.get("id_value") or old.get("values", {}).get("id", "see state")
                append(deployment, action, address, resource_id)
                completed.add((action, address))
                if action == "delete" and old:
                    for name, child_id in companions(old):
                        append(deployment, "delete with parent", f"{address}: {name}", child_id)
            elif event["type"] == "apply_errored":
                hook = event["hook"]
                append(deployment, "failed; reconcile partial state", hook["resource"]["addr"], hook["action"])
    except BaseException:
        # Stop further mutations if journaling fails. Terraform handles SIGINT gracefully.
        process.send_signal(2)
        process.wait()
        raise
    result = process.wait()
    after = resources(json.loads(subprocess.check_output([terraform, "show", "-json"], text=True)))
    for resource in after:
        old = previous.get(resource["address"])
        if not old or old["values"].get("id") != resource["values"].get("id"):
            if ("create", resource["address"]) not in completed:
                append(deployment, "create observed in partial state", resource["address"], resource["values"].get("id"))
            for name, child_id in companions(resource):
                append(deployment, "create with parent", f"{resource['address']}: {name}", child_id)
    record_implicit_keys(deployment, before, after, started)
    append(deployment, "end", "Terraform saved plan", f"exit={result}; managed resources remaining={len(after)}")
    print(f"Resource events appended to {log_path()}. Archive according to your retention policy.", flush=True)
    return result


if __name__ == "__main__":
    sys.exit(main())
