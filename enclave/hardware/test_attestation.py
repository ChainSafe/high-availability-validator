"""Synthetic-chain tests; the real AWS root is never replaced outside these tests."""
import datetime
import importlib.util
from pathlib import Path
import time
import unittest
from unittest.mock import patch

import cbor2
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.x509.oid import NameOID

spec = importlib.util.spec_from_file_location("verifier", Path(__file__).with_name("verify-attestation.py"))
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


class AttestationTest(unittest.TestCase):
    def setUp(self):
        now = datetime.datetime.now(datetime.timezone.utc)
        root_key = ec.generate_private_key(ec.SECP384R1())
        self.key = ec.generate_private_key(ec.SECP384R1())
        root_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test root")])
        def certificate(subject, key, ca):
            return (x509.CertificateBuilder().subject_name(subject).issuer_name(root_name)
                    .public_key(key.public_key()).serial_number(x509.random_serial_number())
                    .not_valid_before(now - datetime.timedelta(minutes=5))
                    .not_valid_after(now + datetime.timedelta(hours=1))
                    .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
                    .sign(root_key, hashes.SHA384()))
        root = certificate(root_name, root_key, True)
        leaf = certificate(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test leaf")]), self.key, False)
        self.root = root.public_bytes(serialization.Encoding.PEM)
        self.pin = root.fingerprint(hashes.SHA256()).hex()
        self.payload = {"digest": "SHA384", "timestamp": int(time.time() * 1000), "nonce": b"nonce",
                        "pcrs": {i: bytes([i + 1]) * 48 for i in range(3)},
                        "certificate": leaf.public_bytes(serialization.Encoding.DER),
                        "cabundle": [root.public_bytes(serialization.Encoding.DER)]}
        self.expected = {f"PCR{i}": value.hex() for i, value in self.payload["pcrs"].items()}

    def document(self):
        protected = cbor2.dumps({1: -35})
        payload = cbor2.dumps(self.payload)
        der = self.key.sign(cbor2.dumps(["Signature1", protected, b"", payload]), ec.ECDSA(hashes.SHA384()))
        r, s = utils.decode_dss_signature(der)
        return cbor2.dumps([protected, {}, payload, r.to_bytes(48, "big") + s.to_bytes(48, "big")])

    def verify(self, document=None, nonce=b"nonce", expected=None, archived=False):
        with patch.object(verifier, "ROOT_SHA256", self.pin):
            return verifier.verify(document or self.document(), self.root, expected or self.expected, nonce, archived)

    def test_valid_chain_signature_nonce_and_pcrs(self):
        self.assertTrue(self.verify()["ok"])

    def test_wrong_root_pin(self):
        with self.assertRaisesRegex(AssertionError, "Wrong AWS root"):
            verifier.verify(self.document(), self.root, self.expected, b"nonce")

    def test_nonce_mismatch(self):
        with self.assertRaisesRegex(AssertionError, "Nonce mismatch"):
            self.verify(nonce=b"wrong")

    def test_pcr_mismatch(self):
        with self.assertRaisesRegex(AssertionError, "PCR1 mismatch"):
            self.verify(expected={**self.expected, "PCR1": "00" * 48})

    def test_modified_signed_payload(self):
        cose = cbor2.loads(self.document())
        content = cbor2.loads(cose[2])
        content["timestamp"] += 1
        cose[2] = cbor2.dumps(content)
        from cryptography.exceptions import InvalidSignature
        with self.assertRaises(InvalidSignature):
            self.verify(cbor2.dumps(cose))

    def test_stale_document(self):
        self.payload["timestamp"] -= 20 * 60 * 1000
        with self.assertRaisesRegex(AssertionError, "not fresh"):
            self.verify()

    def test_untrusted_leaf(self):
        other = AttestationTest()
        other.setUp()
        self.payload["certificate"] = other.payload["certificate"]
        self.key = other.key
        import subprocess
        with self.assertRaises(subprocess.CalledProcessError):
            self.verify()


if __name__ == "__main__":
    unittest.main()
