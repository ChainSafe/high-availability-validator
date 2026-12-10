#!/usr/bin/env python3
"""Archive this working branch's resource records into its existing state bucket."""
import argparse
import base64
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("journal", ROOT.parents[1] / "aws/tools/log-terraform.py")
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--settings", type=Path, required=True)
    parser.add_argument("--region", required=True)
    args = parser.parse_args()
    settings = json.loads(args.settings.read_text())
    account, bucket = settings["aws_account_id"], settings["state_bucket_name"]
    os.environ["AWS_RESOURCE_LOG"] = str(ROOT / "records/events.jsonl")

    def aws(*arguments):
        return json.loads(subprocess.check_output([
            "aws", *arguments, "--region", args.region, "--output", "json"
        ], text=True, timeout=60))

    identity = aws("sts", "get-caller-identity")
    assert identity["Account"] == account, "Wrong AWS account"
    expected_role = settings["bootstrap_admin_role_arn"].split("/")[-1]
    assert identity["Arn"].startswith(f"arn:aws:sts::{account}:assumed-role/{expected_role}/")
    target = ["--bucket", bucket, "--expected-bucket-owner", account]
    assert aws("s3api", "get-bucket-versioning", *target).get("Status") == "Enabled"
    assert all(aws("s3api", "get-public-access-block", *target)["PublicAccessBlockConfiguration"].values())
    prefix = "resource-records/" + datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    receipts = []

    def upload(path, relative):
        data = path.read_bytes()
        digest = hashlib.sha256(data).digest()
        key = f"{prefix}/{relative}"
        location = f"s3://{bucket}/{key}"
        journal.append("resource-records", "archive attempt", "S3 object", location)
        result = aws("s3api", "put-object", *target, "--key", key, "--body", str(path),
                     "--server-side-encryption", "AES256", "--checksum-algorithm", "SHA256",
                     "--checksum-sha256", base64.b64encode(digest).decode(), "--if-none-match", "*")
        version = result["VersionId"]
        journal.append("resource-records", "create", "S3 archive object", f"{location}; version={version}")
        head = aws("s3api", "head-object", *target, "--key", key, "--version-id", version,
                   "--checksum-mode", "ENABLED")
        assert head["ChecksumSHA256"] == base64.b64encode(digest).decode()
        assert head["ContentLength"] == len(data) and head["ServerSideEncryption"] == "AES256"
        receipt = {"key": key, "version": version, "sha256": digest.hex(), "bytes": len(data)}
        receipts.append(receipt)
        journal.append("resource-records", "archive verified", "S3 object", f"{location}; sha256={digest.hex()}")

    for path in [ROOT / "records/RESOURCE-LOG.md", *sorted((ROOT / "records/snapshots").glob("*.md"))]:
        upload(path, str(path.relative_to(ROOT / "records")))
    # Freeze the event stream before uploading it; new archive events stay in the local journal.
    snapshot = ROOT / "local/events-snapshot.jsonl"
    snapshot.parent.mkdir(exist_ok=True)
    snapshot.write_bytes((ROOT / "records/events.jsonl").read_bytes())
    snapshot.chmod(0o600)
    upload(snapshot, "events.jsonl")
    receipt_path = ROOT / "records/archive-receipt.json"
    receipt_path.write_text(json.dumps({"bucket": bucket, "region": args.region,
                                      "prefix": prefix, "objects": receipts}, indent=2) + "\n")
    receipt_path.chmod(0o600)
    # The manifest lists the archived source records; S3 metadata identifies the manifest itself.
    upload(receipt_path, "manifest.json")
    print(f"Archived and checksum-verified {len(receipts)} objects under {prefix}/ in the existing bucket.")


if __name__ == "__main__":
    main()
