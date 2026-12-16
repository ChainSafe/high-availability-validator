#!/usr/bin/env python3
"""Prepare disposable database material. AWS account root is required; never prints credentials."""
import argparse
import base64
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile


def aws(*arguments, region):
    result = subprocess.run(
        ["aws", *arguments, "--region", region, "--output", "json"],
        capture_output=True, text=True, timeout=60, env=dict(os.environ, AWS_PAGER=""),
    )
    if result.returncode:
        # Do not echo provider responses, which could contain operational material.
        raise ValueError(f"AWS {arguments[0]} {arguments[1]} failed; check root credentials and the test inventory")
    return json.loads(result.stdout)


def scram(password, salt, iterations=4096):
    salted = hashlib.pbkdf2_hmac("sha256", password.encode("ascii"), salt, iterations)
    client = hmac.digest(salted, b"Client Key", "sha256")
    stored = hashlib.sha256(client).digest()
    server = hmac.digest(salted, b"Server Key", "sha256")
    encode = lambda value: base64.b64encode(value).decode("ascii")
    return f"SCRAM-SHA-256${iterations}:{encode(salt)}${encode(stored)}:{encode(server)}"


def verify_scram(password, verifier):
    try:
        _, parameters, _ = verifier.split("$")
        iterations, salt = parameters.split(":")
        iterations = int(iterations)
        if not 4096 <= iterations <= 1000000:
            return False
        expected = scram(password, base64.b64decode(salt, validate=True), iterations)
        return hmac.compare_digest(expected, verifier)
    except (ValueError, UnicodeError):
        return False


def inventory_contract(inventory):
    variables = inventory["all"]["vars"]
    workloads = inventory["all"]["children"]["managed_hosts"]["children"]
    if variables["deployment_kind"] != "single-colocated-postgres-signer" or not re.fullmatch(r"test-[a-z0-9-]{1,30}", variables["deployment_name"]):
        raise ValueError("Expected the disposable test-signer inventory")
    if set(workloads) != {"postgres", "signers"} or any(set(group["hosts"]) != {"test-signer"} for group in workloads.values()):
        raise ValueError("Expected one colocated test-signer host")
    host = workloads["postgres"]["hosts"]["test-signer"]
    region = host["ansible_aws_ssm_region"]
    if not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", region) or host["private_ip"] != "10.77.0.10" or not re.fullmatch(re.escape(region) + r"[a-z]", host["availability_zone"]):
        raise ValueError("Unexpected test host network")
    arn = variables["admin_secret_arn"]
    match = re.fullmatch(rf"arn:aws:secretsmanager:{re.escape(region)}:([0-9]{{12}}):secret:([A-Za-z0-9/_+=.@-]+)", arn)
    if not match or not match[2].startswith(variables["deployment_name"] + "/postgres/admin-"):
        raise ValueError("Expected this deployment's administrator secret ARN")
    return {"deployment_name": variables["deployment_name"], "admin_secret_arn": arn,
            "private_ip": host["private_ip"], "account_id": match[1], "region": region}


def administrator_password(contract, directory):
    identity = aws("sts", "get-caller-identity", region=contract["region"])
    if identity["Arn"] != f"arn:aws:iam::{contract['account_id']}:root":
        raise ValueError("Only this AWS account's root may prepare the administrator secret")
    arn = contract["admin_secret_arn"]
    metadata = aws("secretsmanager", "describe-secret", "--secret-id", arn, region=contract["region"])
    if not metadata.get("VersionIdsToStages"):
        password = secrets.token_urlsafe(48)
        # AWS CLI reads a private temporary file, never a password in argv or Terraform state.
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, prefix=".admin-secret-") as temporary:
            json.dump({"username": "postgres", "password": password}, temporary)
            temporary.flush()
            aws("secretsmanager", "put-secret-value", "--secret-id", arn,
                "--secret-string", "file://" + temporary.name, region=contract["region"])
    value = json.loads(aws("secretsmanager", "get-secret-value", "--secret-id", arn, region=contract["region"])["SecretString"])
    password = value["password"]
    if value["username"] != "postgres" or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", password):
        raise ValueError("Expected this test helper's generated postgres credential; refusing to replace it")
    return password


def openssl(*arguments):
    result = subprocess.run(["openssl", *arguments], capture_output=True, timeout=30)
    if result.returncode:
        raise ValueError("OpenSSL test-certificate generation failed")


def prepare(inventory, destination):
    contract = inventory_contract(inventory)
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Serialize reruns from this controller, including first publication to the empty secret.
    with open(destination.parent / ("." + destination.name + ".lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        password = administrator_password(contract, destination.parent)
        node = destination / "test-signer"
        if destination.exists():
            previous = json.loads((destination / "manifest.json").read_text())
            previous.setdefault("region", contract["region"])
            if previous != contract:
                raise ValueError("Runtime directory belongs to a different deployment; refusing to overwrite")
            required = [node / "credentials.env", node / "admin-password.scram", destination / "ca.key",
                        node / "tls/ca.crt", node / "tls/node.crt", node / "tls/node.key"]
            if not all(path.is_file() and path.stat().st_size for path in required):
                raise ValueError("Runtime material is incomplete; inspect it before retrying")
            if not verify_scram(password, (node / "admin-password.scram").read_text().strip()):
                raise ValueError("Administrator verifier no longer matches the stored secret; refusing rotation")
            return False
        staging = Path(tempfile.mkdtemp(prefix=".runtime-", dir=destination.parent))
        try:
            node = staging / "test-signer"
            tls = node / "tls"
            tls.mkdir(parents=True, mode=0o700)
            (node / "credentials.env").write_text("PATRONI_REPLICATION_PASSWORD=" + secrets.token_urlsafe(48) + "\n")
            (node / "admin-password.scram").write_text(scram(password, secrets.token_bytes(16)) + "\n")
            openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
                    "-keyout", str(staging / "ca.key"), "-out", str(tls / "ca.crt"), "-days", "30",
                    "-subj", "/CN=disposable-signer-test-ca", "-addext", "basicConstraints=critical,CA:TRUE",
                    "-addext", "keyUsage=critical,keyCertSign,cRLSign")
            openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
                    "-keyout", str(tls / "node.key"), "-out", str(staging / "node.csr"), "-subj", "/CN=test-signer")
            extensions = staging / "node.ext"
            extensions.write_text("basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n"
                                  "extendedKeyUsage=serverAuth,clientAuth\nsubjectAltName=IP:10.77.0.10,DNS:test-signer\n")
            openssl("x509", "-req", "-in", str(staging / "node.csr"), "-CA", str(tls / "ca.crt"),
                    "-CAkey", str(staging / "ca.key"), "-set_serial", str(secrets.randbits(128) or 1),
                    "-out", str(tls / "node.crt"), "-days", "30", "-extfile", str(extensions))
            (staging / "node.csr").unlink()
            extensions.unlink()
            (staging / "manifest.json").write_text(json.dumps(contract, indent=2) + "\n")
            for path in staging.rglob("*"):
                path.chmod(0o700 if path.is_dir() else 0o600)
            staging.rename(destination)
        finally:
            if staging.exists():
                shutil.rmtree(staging)
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", type=Path, default=Path("inventory.json"))
    parser.add_argument("--runtime-dir", type=Path, default=Path("runtime"))
    args = parser.parse_args()
    os.umask(0o077)
    try:
        changed = prepare(json.loads(args.inventory.read_text()), args.runtime_dir)
        print("Runtime material prepared." if changed else "Existing runtime material verified; unchanged.")
    except (ValueError, KeyError, OSError, subprocess.TimeoutExpired):
        # Avoid leaking secret content through exception representations.
        parser.exit(1, "Runtime preparation failed; check root identity, inventory, AWS access, and existing runtime files.\n")
