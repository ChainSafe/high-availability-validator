#!/usr/bin/env python3
"""Bounded, logged SSM commands and temporary S3 transfers for qualification hosts only.

Run with the AWS Ansible venv's Python (boto3). No credentials are forwarded.
Never pass private runtime material as a command or evidence file.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import sys
import time
import uuid

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import ClientError

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("resource_log", ROOT / "infrastructure/aws/tools/log-terraform.py")
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)


def sanitized(text):
    text = re.sub(r"https://[^\s'\"]*X-Amz-[^\s'\"]*", "[presigned URL redacted]", text)
    return re.sub(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", "[access key ID redacted]", text)


class Remote:
    def __init__(self, instance):
        account = os.environ.get("AWS_EXPECTED_ACCOUNT_ID", "")
        region = os.environ.get("AWS_REGION", "")
        if not re.fullmatch(r"[0-9]{12}", account) or not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", region):
            raise ValueError("Set AWS_EXPECTED_ACCOUNT_ID and AWS_REGION explicitly")
        journal.log_path()
        session = boto3.Session(region_name=region)
        config = Config(connect_timeout=10, read_timeout=30, retries={"total_max_attempts": 3, "mode": "standard"})
        identity = session.client("sts", config=config).get_caller_identity()
        if identity["Account"] != account:
            raise ValueError("Wrong AWS account")
        host = session.client("ec2", config=config).describe_instances(InstanceIds=[instance])["Reservations"][0]["Instances"][0]
        tags = {tag["Key"]: tag["Value"] for tag in host.get("Tags", [])}
        if tags.get("Purpose") != "nitro-kernel-qualification":
            raise ValueError("Not a qualification host")
        self.deployment = tags["Deployment"]
        self.instance = instance
        self.ssm = session.client("ssm", config=config)
        # Force regional presigned URLs: the global hostname can expect a us-east-1 signature.
        self.s3 = session.client("s3", config=config.merge(Config(
            signature_version="s3v4", s3={"us_east_1_regional_endpoint": "regional"})))

    def run(self, command, timeout=3600):
        result = self.ssm.send_command(InstanceIds=[self.instance], DocumentName="AWS-RunShellScript",
                                      Parameters={"commands": [command], "executionTimeout": [str(timeout)]},
                                      TimeoutSeconds=120, Comment="Nitro kernel qualification")
        command_id = result["Command"]["CommandId"]
        journal.append(self.deployment, "execute", "SSM Run Command",
                       f"{command_id}; instance={self.instance}; script_sha256={hashlib.sha256(command.encode()).hexdigest()}")
        return command_id

    def poll(self, command_id):
        try:
            response = self.ssm.get_command_invocation(CommandId=command_id, InstanceId=self.instance)
        except self.ssm.exceptions.InvocationDoesNotExist:
            return {"CommandId": command_id, "Status": "Pending"}
        return {key: sanitized(value) if isinstance(value, str) else value for key, value in response.items()
                if key in ("CommandId", "InstanceId", "Status", "ResponseCode", "ExecutionStartDateTime", "ExecutionEndDateTime", "ExecutionElapsedTime", "StandardOutputContent", "StandardErrorContent")}

    def wait(self, command_id, seconds=600):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            result = self.poll(command_id)
            if result["Status"] not in ("Pending", "InProgress", "Delayed"):
                if result["Status"] != "Success":
                    raise RuntimeError(json.dumps(result))
                return result
            time.sleep(2)
        raise TimeoutError(f"SSM command still running: {command_id}")

    def transfer(self, direction, bucket, local, remote):
        if not bucket.startswith(self.deployment + "-ansible-"):
            raise ValueError("Bucket does not belong to this deployment")
        key = "hardware/" + uuid.uuid4().hex + "/" + local.name
        location = f"s3://{bucket}/{key}"
        journal.append(self.deployment, "transfer attempt", "S3 object", location)
        try:
            if direction == "put":
                self.s3.upload_file(str(local), bucket, key,
                                    Config=TransferConfig(multipart_threshold=5 * 1024**3))
                journal.append(self.deployment, "create", "S3 artifact", f"{location}; bytes={local.stat().st_size}")
                url = self.s3.generate_presigned_url("get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=900)
                command = f"set -e\nmkdir -p {shlex.quote(str(Path(remote).parent))}\ncurl -fsSL {shlex.quote(url)} -o {shlex.quote(remote)}\nsha256sum {shlex.quote(remote)}"
            else:
                url = self.s3.generate_presigned_url("put_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=900)
                command = f"set -e\ncurl -fsS -X PUT --upload-file {shlex.quote(remote)} {shlex.quote(url)}\nsha256sum {shlex.quote(remote)}"
            result = self.wait(self.run(command, 600))
            if direction == "get":
                journal.append(self.deployment, "create", "S3 evidence", location)
                local.parent.mkdir(parents=True, exist_ok=True)
                self.s3.download_file(bucket, key, str(local))
            digest = hashlib.sha256(local.read_bytes()).hexdigest()
            if digest not in result["StandardOutputContent"]:
                raise ValueError("Transfer SHA-256 mismatch")
            return {"sha256": digest, "bytes": local.stat().st_size, "remote": remote, "command": result}
        finally:
            # Even an interrupted/failed PUT can leave an object. Preserve the attempted identity.
            self.s3.delete_object(Bucket=bucket, Key=key)
            try:
                self.s3.head_object(Bucket=bucket, Key=key)
            except ClientError as error:
                if error.response["Error"]["Code"] != "404":
                    raise
            else:
                raise RuntimeError("Transfer object still exists after deletion")
            journal.append(self.deployment, "delete verified", "S3 transfer object", location)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--instance", required=True)
    sub = parser.add_subparsers(dest="action", required=True)
    run = sub.add_parser("run")
    run.add_argument("script", type=Path)
    run.add_argument("--timeout", type=int, default=3600)
    poll = sub.add_parser("poll")
    poll.add_argument("command")
    poll.add_argument("--output", type=Path)
    for name in ("put", "get"):
        transfer = sub.add_parser(name)
        transfer.add_argument("--bucket", required=True)
        transfer.add_argument("local", type=Path)
        transfer.add_argument("remote")
    args = parser.parse_args()
    remote = Remote(args.instance)
    if args.action == "run":
        result = {"CommandId": remote.run(args.script.read_text(), args.timeout)}
    elif args.action == "poll":
        result = remote.poll(args.command)
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(result, indent=2) + "\n")
    else:
        result = remote.transfer(args.action, args.bucket, args.local, args.remote)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
