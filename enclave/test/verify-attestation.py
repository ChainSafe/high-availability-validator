#!/usr/bin/env python3
"""Verify saved probe evidence against the AWS root, nonce and explicit EIF PCRs.

Requires cbor2, cryptography and OpenSSL. This is a qualification verifier, not a
production attestation protocol. Root fingerprint: AWS verify-root documentation.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import time

import cbor2
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils

ROOT_SHA256 = "641a0321a3e244efe456463195d606317ed7cdcc3c1756e09893f3c68f79bb5b"


def verify(document, root_pem, expected, nonce, archived=False):
    root = x509.load_pem_x509_certificate(root_pem)
    assert root.fingerprint(hashes.SHA256()).hex() == ROOT_SHA256, "Wrong AWS root"
    cose = cbor2.loads(document)
    if isinstance(cose, cbor2.CBORTag):
        assert cose.tag == 18
        cose = cose.value
    assert len(cose) == 4
    protected, unprotected, payload, signature = cose
    assert cbor2.loads(protected) == {1: -35} and not unprotected, "Expected protected ES384"
    assert len(signature) == 96
    content = cbor2.loads(payload)
    assert content["digest"] == "SHA384"
    assert content.get("nonce") == nonce, "Nonce mismatch"
    pcrs = {f"PCR{index}": value.hex() for index, value in content["pcrs"].items()}
    for index in range(3):
        key = f"PCR{index}"
        assert pcrs[key].lower() == expected[key].lower(), f"{key} mismatch"
    now = time.time()
    issued = content["timestamp"] / 1000
    if not archived:
        assert abs(now - issued) < 600, "Attestation is not fresh (ten-minute qualification window)"
    leaf = x509.load_der_x509_certificate(content["certificate"])
    key = leaf.public_key()
    assert isinstance(key, ec.EllipticCurvePublicKey) and key.curve.name == "secp384r1"
    der_signature = utils.encode_dss_signature(int.from_bytes(signature[:48], "big"), int.from_bytes(signature[48:], "big"))
    signed = cbor2.dumps(["Signature1", protected, b"", payload])
    key.verify(der_signature, signed, ec.ECDSA(hashes.SHA384()))
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        (directory / "root.pem").write_bytes(root_pem)
        (directory / "leaf.pem").write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
        (directory / "chain.pem").write_bytes(b"".join(x509.load_der_x509_certificate(cert).public_bytes(serialization.Encoding.PEM) for cert in content["cabundle"]))
        command = ["openssl", "verify", "-CAfile", str(directory / "root.pem"), "-untrusted", str(directory / "chain.pem"), "-purpose", "any"]
        if archived:
            command += ["-attime", str(int(issued))]
        result = subprocess.run(command + [str(directory / "leaf.pem")], check=True, text=True, capture_output=True)
        assert result.stdout.strip().endswith(": OK")
    return {"ok": True, "coseSignature": "ES384 verified", "certificateChain": "verified to pinned AWS Nitro root",
            "rootSha256": ROOT_SHA256, "nonce": nonce.hex(), "pcrs": pcrs,
            "timestampMs": content["timestamp"], "verificationTimeMs": int(now * 1000), "archived": archived,
            "documentSha256": hashlib.sha256(document).hexdigest(),
            "publicKeySha256": hashlib.sha256(content["public_key"]).hexdigest() if content.get("public_key") else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--attestation", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--measurements", type=Path, required=True)
    parser.add_argument("--nonce", required=True)
    parser.add_argument("--archived", action="store_true", help="Verify at signed issuance time, explicitly without a freshness claim")
    args = parser.parse_args()
    evidence = json.loads(args.attestation.read_text())
    expected = json.loads(args.measurements.read_text())
    expected = expected.get("Measurements", expected)
    result = verify(base64.b64decode(evidence["document"], validate=True), args.root.read_bytes(), expected,
                    bytes.fromhex(args.nonce), args.archived)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
