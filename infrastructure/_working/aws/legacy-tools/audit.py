#!/usr/bin/env python3
"""Publish account-redacted audit records while retaining private originals outside Git."""
import hashlib
import json
import os
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
SETTINGS = ROOT / "deployments/terraform-state/admin/terraform.tfvars.json"


def private_append(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "a") as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(value)
        output.flush()
        os.fsync(output.fileno())


def pseudonym(kind, value):
    return f"{kind}-{hashlib.sha256(value.encode()).hexdigest()[:12]}"


def public_text(value):
    text = str(value)
    if os.environ.get("AWS_PROFILE"):
        text = text.replace(os.environ["AWS_PROFILE"], "AWS_PROFILE_REDACTED")
    # These are deployment configuration, not credentials. Other operators supply their own file.
    if SETTINGS.is_file():
        settings = json.loads(SETTINGS.read_text())
        role = settings.get("bootstrap_admin_role_arn")
        bucket = settings.get("state_bucket_name")
        if role:
            text = text.replace(role, "arn:aws:iam::ACCOUNT_ID_REDACTED:role/INFRASTRUCTURE_ADMIN")
        if bucket:
            text = text.replace(bucket, "STATE_BUCKET_REDACTED")
    text = re.sub(r"(?<![A-Za-z0-9])\d{12}(?![A-Za-z0-9])", "ACCOUNT_ID_REDACTED", text)
    text = re.sub(r"AWSReservedSSO_[A-Za-z0-9_]+", "INFRASTRUCTURE_ADMIN", text)
    text = re.sub(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}", "OPERATOR_REDACTED", text)
    text = re.sub(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", lambda m: pseudonym("access-key", m[0]), text)
    text = re.sub(r"\b[a-z0-9-]+\.elb\.[a-z0-9-]+\.amazonaws\.com\b", lambda m: pseudonym("nlb", m[0]) + ".example.invalid", text)
    text = re.sub(r"\bec2-[0-9-]+\.[a-z0-9.-]+\.amazonaws\.com\b", lambda m: pseudonym("host", m[0]) + ".example.invalid", text)
    text = re.sub(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])", lambda m: pseudonym("ip", m[0]), text)
    text = re.sub(r"/Users/[^/\s\"\\]+|/home/[^/\s\"\\]+", "/home/OPERATOR_REDACTED", text)
    return text
