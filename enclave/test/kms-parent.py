#!/usr/bin/env python3
"""Exercise test KMS release with the disposable parent's instance role.

Requires boto3, cbor2, cryptography, OpenSSL. No credential or plaintext logging.
"""
import argparse
import base64
import importlib.util
import json
import os
import re
from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account-id", required=True)
    parser.add_argument("--region", required=True)
    parser.add_argument("--cid", type=int, default=16)
    parser.add_argument("--key", required=True)
    parser.add_argument("--parent-role", required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--measurements", type=Path, required=True)
    parser.add_argument("--ciphertext", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--expect-denied", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    checks = module("checks", "parent-checks.py")
    verifier = module("verifier", "verify-attestation.py")
    # On EC2 use only IMDS instance credentials; never forward a controller profile.
    for variable in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"):
        assert not os.environ.get(variable), "Run with the instance role, without credential overrides"
    config = Config(connect_timeout=10, read_timeout=30, retries={"total_max_attempts": 3, "mode": "standard"})
    assert re.fullmatch(r"[0-9]{12}", args.account_id), "Invalid expected account"
    session = boto3.Session(region_name=args.region)
    identity = session.client("sts", config=config).get_caller_identity()
    assert identity["Account"] == args.account_id
    assert identity["Arn"].startswith(f"arn:aws:sts::{args.account_id}:assumed-role/{args.parent_role}/")
    nonce = os.urandom(32)
    evidence = checks.snapshot(args.cid, "/kms/recipient?nonce=" + nonce.hex())
    checks.save(args.output, "recipient.json", evidence)
    document = base64.b64decode(evidence["document"], validate=True)
    expected = json.loads(args.measurements.read_text())
    expected = expected.get("Measurements", expected)
    verified = verifier.verify(document, args.root.read_bytes(), expected, nonce)
    assert verified["publicKeySha256"], "Recipient attestation has no public key"
    checks.save(args.output, "verification.json", verified)
    result = {"keyArn": args.key, "callerArn": identity["Arn"], "expectDenied": args.expect_denied}
    try:
        released = session.client("kms", config=config).decrypt(
            KeyId=args.key, CiphertextBlob=args.ciphertext.read_bytes(),
            EncryptionAlgorithm="RSAES_OAEP_SHA_256",
            Recipient={"KeyEncryptionAlgorithm": "RSAES_OAEP_SHA_256", "AttestationDocument": document})
        assert not released.get("Plaintext"), "KMS unexpectedly returned plaintext to the parent"
        cms = released["CiphertextForRecipient"]
        decrypted = json.loads(checks.http(args.cid, "/kms/decrypt", cms)[0])
        result.update(released=True, encryptedRecipientBytes=len(cms), enclaveResult=decrypted,
                      ok=not args.expect_denied and decrypted.get("sha256") == args.expected_sha256)
    except ClientError as error:
        code = error.response["Error"]["Code"]
        result.update(released=False, errorCode=code, errorMessage=error.response["Error"]["Message"],
                      ok=args.expect_denied and code == "AccessDeniedException")
    checks.save(args.output, "kms.json", result)
    print(json.dumps(result, indent=2))
    if not result["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
