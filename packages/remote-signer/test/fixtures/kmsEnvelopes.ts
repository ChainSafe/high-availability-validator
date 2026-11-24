// CMS messages for the tests of `src/bundle/cms.ts`. None of them was made by this
// repository's code: that is the point of them.
//
// 1. `AWS_KMS_RESPONSES`: the two `CiphertextForRecipient` values in AWS's own tests,
//    aws-nitro-enclaves-sdk-c at commit f2dbc3fb1ab9b4496ff8ebc077d24e5f24265923,
//    `tests/kmstool-enclaves/cms_test.c` (`input_ber`, `input_ber_w_ctx`), with the values AWS's
//    parser is expected to extract from each. Copyright Amazon.com, Inc. or its affiliates,
//    Apache-2.0. AWS's comments call them "CMS response from KMS". The private keys they were
//    encrypted to are not published, so they can be parsed but not decrypted.
//
// 2. `OPENSSL_ENVELOPES`: made by the `openssl cms` command (OpenSSL 3.6.1) for the RSA key
//    below, a key that exists only for these tests. They can be decrypted: the plaintext is
//    `DATA_KEY`. They differ from KMS's form in one way that matters to a parser: OpenSSL
//    leaves out the NULL parameter of the SHA-256 algorithm identifiers, KMS writes it.
//
// 3. `OPENSSL_REFUSED`: valid CMS messages from the same command that are not what KMS sends.
//
// How the OpenSSL fixtures were made (`$SKI` is 32 random bytes in hex, as KMS's key
// identifier is 32 bytes; OpenSSL's default would be 20):
//
//   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out recipient-key.pem
//   openssl req -x509 -new -key recipient-key.pem -days 1 -subj "/CN=recipient" \
//     -addext "subjectKeyIdentifier=$SKI" -out recipient-cert.pem
//   OAEP="-keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -keyopt rsa_mgf1_md:sha256"
//   ENC="openssl cms -encrypt -binary -outform DER -in data-key.bin"
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem -keyid $OAEP    # stream
//   $ENC -aes-256-cbc         -recip recipient-cert.pem -keyid $OAEP    # definite
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem        $OAEP    # issuerAndSerial
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem -keyid          # pkcs1v15
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem -keyid -keyopt rsa_padding_mode:oaep   # oaepSha1
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem -keyid -keyopt rsa_padding_mode:oaep \
//     -keyopt rsa_oaep_md:sha256 -keyopt rsa_mgf1_md:sha1               # oaepMgf1Sha1
//   $ENC -aes-128-cbc -stream -recip recipient-cert.pem -keyid $OAEP    # aes128
//   $ENC -aes-256-gcm -stream -recip recipient-cert.pem -keyid $OAEP    # aes256Gcm
//   $ENC -aes-256-cbc -stream -recip recipient-cert.pem -keyid $OAEP \
//     -recip other-cert.pem -keyid $OAEP                                # twoRecipients

function fromHex(lines: string[]): Uint8Array {
  return new Uint8Array(Buffer.from(lines.join(""), "hex"));
}

function fromBase64(lines: string[]): Uint8Array {
  return new Uint8Array(Buffer.from(lines.join(""), "base64"));
}

export interface AwsKmsResponseVector {
  name: string;
  /** `CiphertextForRecipient` */
  envelope: Uint8Array;
  /** What AWS's parser extracts from it */
  encryptedKey: Uint8Array;
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

export const AWS_KMS_RESPONSES: AwsKmsResponseVector[] = [
  {
    name: "content as a constructed string (input_ber)",
    envelope: fromHex([
    "308006092a864886f70d010703a08030800201023182016b3082016702010280207087b55df94ba3255cdf3c01840a2a",
    "a3ec93620625d601cf56f97bde7a3d2eb1303c06092a864886f70d010107302fa00f300d060960864801650304020105",
    "00a11c301a06092a864886f70d010108300d0609608648016503040201050004820100a0614593a030ee336bfff07661",
    "8b0130d045de9f4d183d83c5da882f13abc1f4bf0d13645869393442ab582e6a04d697d52d5623e367e7e92db6ebd2bd",
    "07735b153f2826bee5df8e16c713a1e85cb6ba85e88681335c7e941a94abf0c0113e030916e2b6e1826db4ffb919b8e1",
    "b6f59ec277e58de40b0ffeecaa0d94fbcb290374ed3dfc35d31a8f43ae1300fe20fdd986d4b8565657451f9dc693e134",
    "678920221c58a28da5e71ab6b31caa445825a6385c6c4f5d5d5ebbc2c2570e9647fded36b559647bcb27e58886255f58",
    "2c63d863ecec307d15763abce0b1b812a550938ca4e2d28a74563db52367558d3e2e82ac2a27fe5c9391a007c15f75b9",
    "0ab0dd308006092a864886f70d010701301d060960864801650304012a0410688c6d5f7f31b0fecedf09f2e7c99ac9a0",
    "80043070e5caaffd49ad24efe15bf903be9d19895b777d269b57b025f6f67e7ef93f94464515f2ebe034ea0b7621a1ff",
    "19292e00000000000000000000",
    ]),
    encryptedKey: fromHex([
    "a0614593a030ee336bfff076618b0130d045de9f4d183d83c5da882f13abc1f4bf0d13645869393442ab582e6a04d697",
    "d52d5623e367e7e92db6ebd2bd07735b153f2826bee5df8e16c713a1e85cb6ba85e88681335c7e941a94abf0c0113e03",
    "0916e2b6e1826db4ffb919b8e1b6f59ec277e58de40b0ffeecaa0d94fbcb290374ed3dfc35d31a8f43ae1300fe20fdd9",
    "86d4b8565657451f9dc693e134678920221c58a28da5e71ab6b31caa445825a6385c6c4f5d5d5ebbc2c2570e9647fded",
    "36b559647bcb27e58886255f582c63d863ecec307d15763abce0b1b812a550938ca4e2d28a74563db52367558d3e2e82",
    "ac2a27fe5c9391a007c15f75b90ab0dd",
    ]),
    iv: fromHex(["688c6d5f7f31b0fecedf09f2e7c99ac9"]),
    ciphertext: fromHex([
    "70e5caaffd49ad24efe15bf903be9d19895b777d269b57b025f6f67e7ef93f94464515f2ebe034ea0b7621a1ff19292e",
    ]),
  },
  {
    name: "content as one string (input_ber_w_ctx)",
    envelope: fromHex([
    "308006092a864886f70d010703a08030800201023182016b3082016702010280204e61df69e443b8e25c8ae83318cfc7",
    "2d9b6a5176d2167790fdf819c086e6967a303c06092a864886f70d010107302fa00f300d060960864801650304020105",
    "00a11c301a06092a864886f70d010108300d06096086480165030402010500048201004a1ca12202e4ce0b1f8b35cea0",
    "d5d905336caaa5d517eed65f6fd87a0e7b292912652941527a9a8b88f9e7c6b50974074b81a6d43751876e7ca595f55d",
    "f86a4742861945e0b915e4b840b9e043921ebdef92d1588c727bba9cf9360acf9663bc8ba7dab43f2b61a3f49172a076",
    "1800ad03606b5a7f595946c50ab23c7d0014629e70c2f6d410b4967a32e0b6da712ef83b1f095ad4df7b0d3a5847f9af",
    "bd75d729473a070f7979cc0c43a1d5bac77a8ed7b17dbc954e5d88100332bc0e02c283bf01b4c6b160b1150eadfc8d91",
    "d628f5f614af4f384d581fb5f607ab91f60ac3cf777325a8fafe903eff1dd7e4260244e50664aab6244bc3e91951070a",
    "5dc5f8308006092a864886f70d010701301d060960864801650304012a0410e66c1172aee0f2f7be34e3afc6b0e4fe80",
    "101f943eb0105c1b0644df4f7130448a280000000000000000",
    ]),
    encryptedKey: fromHex([
    "4a1ca12202e4ce0b1f8b35cea0d5d905336caaa5d517eed65f6fd87a0e7b292912652941527a9a8b88f9e7c6b5097407",
    "4b81a6d43751876e7ca595f55df86a4742861945e0b915e4b840b9e043921ebdef92d1588c727bba9cf9360acf9663bc",
    "8ba7dab43f2b61a3f49172a0761800ad03606b5a7f595946c50ab23c7d0014629e70c2f6d410b4967a32e0b6da712ef8",
    "3b1f095ad4df7b0d3a5847f9afbd75d729473a070f7979cc0c43a1d5bac77a8ed7b17dbc954e5d88100332bc0e02c283",
    "bf01b4c6b160b1150eadfc8d91d628f5f614af4f384d581fb5f607ab91f60ac3cf777325a8fafe903eff1dd7e4260244",
    "e50664aab6244bc3e91951070a5dc5f8",
    ]),
    iv: fromHex(["e66c1172aee0f2f7be34e3afc6b0e4fe"]),
    ciphertext: fromHex(["1f943eb0105c1b0644df4f7130448a28"]),
  },
];

/** The plaintext of every OpenSSL fixture: bytes 1 to 32 */
export const DATA_KEY = Uint8Array.from({length: 32}, (_, i) => i + 1);

/** RSA-2048, PKCS #8. A test key: it protects nothing. */
export const RECIPIENT_PRIVATE_KEY_PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC9UT7Qyuqg1zB1",
  "YU+LvtzCe0EQjHrpL17nXQRSN1NsGkGK45LqVzw64/XUHmSEzgaYDq55eh+sU2tK",
  "UxbHoaoPj5osvL2QVkEB76+JCFoP+coum6xaEcIjPmaGwXrjA3TJg7xW81vpF8j/",
  "4vf1hfzCj9oUBEQ64pzliE1+gqh3+btIuYTaJwtLhdg2HP9JeMl23lDDK3hmQ52R",
  "eP+XkSiXjdtKEX7aybC7eD40rpsGXkYv9da18LCeZVH74tCpE2S70stuHZwe9JtP",
  "Qk2Hu8kzA2nnM1lbrgUTGQRk670kpD66xf0tQlWPtcsmCxJeJYiCmRcq24UxZYTG",
  "Crh7KctHAgMBAAECggEAAKoWVFlB9YqLyv2qb80drTkNg2dazxKxfJJg/4DeNBTr",
  "gfdGfrgLqBFAvZvVsnmeoE384sRA9DPevoYIIG86z48rdVi8OZNz6vPSY+K5njC8",
  "Oumk8zP4wHLpnTN0oPNUJ5jkwlFcUzcYJ32+bQgpWO10UHmrW6GL92pBC16eBL3E",
  "E+WRN0HGY/3s4yE/XKqQdYCYkjLA1qet3StP4aaLr6IrC3p96C6RfRFvdlgMyoU5",
  "15SR8K4Qh/1ewXC+uvU7dH9LjzFH1GDTe2H7ILosYWY0nBawkjNo+9yhEepq3HsN",
  "Cw4PpEUz/bM/gtPobfbbaDJ9lX1GwM1nr17oa/+hUQKBgQDsjEXvp39CKwQfuV7O",
  "BvRXnsG64mtAXawqQIwVGDVjQcFDvVZgD02o2Ax7YrO2SDuqG1GrtgbhqADNtpAV",
  "2mjVDCsic9NisvAZ7I8uesCl9rG268tqTxeC4AICeXmm6COEb17i3Wsx6IkK4fQ6",
  "JtIFHOxUZpmYS9RFEvC//a6dEwKBgQDM4rCsxHluHe3SBpxA8Dv1G/I1Ra1BmLYJ",
  "vuu/IWMv/OsAkbLmZI400JV3YP4VFO8BlUuofsuFcO/uOIW9XS1w0m/x5VH9soXG",
  "KWtRdmKH4p+aKu79o/uXC3N3S7zotwkMirrrMfYDe3/+gxD+M6sHyfZ3Gh4Jv4xB",
  "D+/n5gyjfQKBgQCTZXDqvZ9RlsZSEksd7D1zH6yuDAoyqGvwRBpFxrj1qXKJCED7",
  "SG3myQE2HTHIYsgy3iUM7zbog6xEgv7Tby4lmxiBtlTAyqlMLhimKL1EbS0dw14U",
  "V0ZaOcVmz1TbiQkgq9kfWkNCbRh/3H43ghsaLoSgrvIEcTPK+ttjdurIWwKBgQCA",
  "p6SriGB7/j01UkNSH8h2nMrWGt+1vjApJIMirNN88cObwuHk/KWzknsY0IYcNN30",
  "T4yHzL7+FzICk+mfRGBhZTM4YXi/5xdLnPyv1bf/fhYcl/MkwJEegulJsvx34V/E",
  "SWUghWnnO+jep+zGwykVpgOnPHY6RtbKkDhklTfAfQKBgH34Ky7Iyk3bRy3PaYE5",
  "rgaUV+DEn8FxgucY3oFa66Grs2Uxr+Op7e6A+QE+BVI2RMqSz2/UK4rbzXqhQVtD",
  "03GWmTkooeXMCzyw9wB3tUs68bLCFA3EBwnNnskkjGHQXyt5akteZiLHDQ1TdxEe",
  "z3pdNBW7nrF6E9EtII3mu8fT",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

/** Another RSA-2048 key, to which none of the single-recipient fixtures is encrypted */
export const OTHER_PRIVATE_KEY_PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCY7T8e947W+kkQ",
  "XUZOioowzUstepSnZhg56Kz+wcrCQSZPT3/xiyytOMoToCGvFjjhHM6QhJi2CyT9",
  "frbvs9f1zrRhF01TEajRVA1H7im36d1f3RGmpczbrHhIk8Th7xLR84OAPPc6Xs0/",
  "xYhxJFe8gInN4b0ns6rW8mNT8BhZIp+SPMiRqTz0EX+ry+hg7y0NtOcHypKhyvDA",
  "MrKzVWen1taudpJ97DxBySi+aGrV5iK3v81Zgz2cs45vtfh5X2uggFTfmsBBQ2oa",
  "VHLw5fA4CdgvaPrcZmUSM7mi7dK7MQ1KVdzhIcu4cnn8qffsYPPYdar2PbAFRdLF",
  "Oq6JsqVNAgMBAAECggEAPgPDm5q3fZ1MoMq6dqI+zPCLgntZqhLAU0d0U/EheKnz",
  "z6jFER4ntW04oUHINxjTYxKL/9YNmZEmZHgM1mK/eopi4paRAFVCePTVV+yQVWkM",
  "oVHkVQiabSDhPElUR2zsXGCcXJYcibqlEC3aGUusGqCjgW6ABwgYiQcNWZ4dOZOs",
  "rrrv6zT6bBs8feHD9SbZ+8CL4DF2SsxU90lPMbdLm4lpmjr+q4llhMUJ6jbu4YrJ",
  "rYNU4eGSSyCaMsabNn34/Cc+epBJtcLuJUhm46H+ToCQXA6nqLF4q4NtjaoCIgKT",
  "naTAkubSxoxUSlrApZ5Cpp46Se99pRPYqa6XiOlxHwKBgQDPFC+ja1yrikytqlUm",
  "aPakTS6QHxG8b03su65Tz2azm7tEV7jelw91pNonPCm9AQhMKlyxKRy+NC4jBbvr",
  "vr9Z3Ujyq64hvqduVsAAIwMXOKYmelkrppFf45a7QvxJzT1jPpuYKtTi6qycTYaT",
  "SjAm43NWLJpJmI9romBMxOwgKwKBgQC9DgX90sCCW0yXKMHq2GH2HBATCl2GX9oL",
  "ZSJISseMcdFcaNW6MkZwlTtY2EeUH1bSMM71FqI6QkuaDR2oGLqXx4ApRXjmhdb1",
  "sr8ayUrigoOYAGhXHORisL5XSY6K/GJbD7n1RBkAqPwwvTwv9Etziz1mJhbIdtxK",
  "T3a+zgccZwKBgH8fPT9tIS6NcBUMg8lYllC2sOb4q8Kp8YRqktIQeFO6PnPuBidf",
  "RLZLxUBgxp6oi5d2SgDX5DU/gzMsyfgm2QEpvyZ6DiPZDp/F0YhD9hnDRPxKD4Ok",
  "dYoQBPBgZtBHlm/ed1YqtRW4Ss6JKRwyZuz4pE06hFy5sxG4VLXMDciRAoGANiv9",
  "hYTNSs0Ufj/ciQml0FqsNHiE4gs3NIqvLx3WXiUDA8K6c1cSnhH05nla0VPFkgcQ",
  "VmQ86gqzFRprBA7J8NHmpGzWvt9dABxO7EL/pTYWtQhw3X1W5/yTHfni0WqOWF+C",
  "PohbzbeeQ+0FgQw0TpB4cHu7jYeZieWJNhVdLkMCgYEAgIFSKk/Dgx+RylQFZ796",
  "fePBgLByKIi39wQo9qK7D5cWOzi7PM5YAXLq+3hRPExCU1ljUWJkr9O4pf0/z0OV",
  "beFpxOgZz3+otYlr0bvspGBSaI7u8Rx7PHaULSmiM7CabvPKlt7t9mg+hIDXwxsJ",
  "TtCyRtx4RdhGndoU7vC/wN8=",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

export const OPENSSL_ENVELOPES: {name: string; description: string; envelope: Uint8Array}[] = [
  {
    name: "stream",
    description: "OpenSSL's streaming output: open-ended lengths, as KMS sends, and the content in two pieces",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggFnMIIBYwIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwOAYJKoZI",
    "hvcNAQEHMCugDTALBglghkgBZQMEAgGhGjAYBgkqhkiG9w0BAQgwCwYJYIZIAWUDBAIBBIIBAGKEGC282KbpvE4G7PuNsXhl",
    "S5y4G+id9O7LdnNuD5eqEt4ELgqS+CJ2NBLd/0aEGIlub0bUlKXHmoazRsoC1v0f0smHOpom6z3AWVG+VeW5MvB3oWl4D+nw",
    "rpL0l1sY3gXP4A5A+Kv7tNgXwcdS8ipKdx73eYcOsaceepn4wseh1n3LGSFeA+mx9Iq3fWLm66qcH3oiCC/ipaHcrRU9XRRI",
    "8BJ72YsFjvPRy4BZEuwdnU6j1PQtBr50f7D2KUbbjPdUGVLEgplVBDlMtXbd7gi/tBCnyGB6afn3XVKUBF7D0E5tPaIOhA44",
    "TjJh59ZLVhpyBIK8bRa/2fdXdreiWLwwgAYJKoZIhvcNAQcBMB0GCWCGSAFlAwQBKgQQRrNcx+HvWCBFaRhteg2Dd6CABCA/",
    "MSTDX6wLCjSVyM0VN7141Tn21wfJKBEtrRNJy93AdgQQqN75vFziFpySFsSHanvCcAAAAAAAAAAAAAA=",
    ]),
  },
  {
    name: "definite",
    description: "The same message with every length stated (DER) and the content as one string",
    envelope: fromBase64([
    "MIIB3wYJKoZIhvcNAQcDoIIB0DCCAcwCAQIxggFnMIIBYwIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYw",
    "OAYJKoZIhvcNAQEHMCugDTALBglghkgBZQMEAgGhGjAYBgkqhkiG9w0BAQgwCwYJYIZIAWUDBAIBBIIBAHWDLIGxM0VIOa3I",
    "AVK3FKUlmlvmuWNAUWTHNt1iK4ug8z7qu5mTq4AxysSgBSmSTG/mKn4Q1rIuAtSrENWJUSmCWGmPBuvW0YQJ7mIjDhVvCeQC",
    "YaTrl9czsWa3impxLfoLjAeAbiiZnYFNY00dr/Bgihv5mn387Y53rhahZmh37hQ6dWOClJpHnspN3cY1W20UdYWSCxmVFkBI",
    "alU149Pqvneisj0uuPK/lfTWXb2iyjEKKbWA6pABq0NbKArpr9TNKVFUBxV3Rz5F4DgWuYu5r4Ej0708GdD1LY0bOA4jpZZX",
    "xRKPXO+1cvQEg96v8hNW5ftR9BRfQPj0Qfn2Z3QwXAYJKoZIhvcNAQcBMB0GCWCGSAFlAwQBKgQQL60vmNAXAz+WpSC/CTI7",
    "3YAwsHWfLljltoNNNwjOkOqCWZEtmOEa7IpixnFu6PMpWlyLad+XeG8vNFJlwOxnUtbY",
    ]),
  },
];

export const OPENSSL_REFUSED: {name: string; description: string; envelope: Uint8Array}[] = [
  {
    name: "issuerAndSerial",
    description: "the recipient is named by certificate issuer and serial number, not by key identifier",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQAxggFzMIIBbwIBADAsMBQxEjAQBgNVBAMMCXJlY2lwaWVudAIUb4eaJYXqAEnR1FylaQru",
    "ME2DhIswOAYJKoZIhvcNAQEHMCugDTALBglghkgBZQMEAgGhGjAYBgkqhkiG9w0BAQgwCwYJYIZIAWUDBAIBBIIBAHLw6G2a",
    "JTMtZzpvjUxaPmEqF9F74UcxbZ3w8If6KLSd2C7XDLd/MnQqkShZwMXU7yDfktRPLd2Sa/RJSrukVYctsIhgMjnrZiDYm2m5",
    "4sGzYLJ9oD+BtNjJp1sqWDk0ZaV0HqlFsdTC4LuXI1SHmSoZs5fYNyLPdh1BbXrvS8ENSbEla4ak4FzuA1VyNMwB9E4Hmj2u",
    "ELp0Yy26M1tq/5mJRh2jQZh7+ok9rD0v3XDNW1JYdCWW/aAvH4nxivOsaoI2hwF8xkyxMNGq1ZtuLaGSc019IlZecfNs4yEY",
    "kp/kg7eoSPDNBko4ywU73tX4e5yzR97tlvWNmGpGSUW2HsYwgAYJKoZIhvcNAQcBMB0GCWCGSAFlAwQBKgQQ6x3VuPIka/II",
    "f6C/br18z6CABCAWvU6bze42K/mmn7aQTfVyW5TFs9lkausHch5yolP53wQQppDIHTETTIP9ANeWWzQhWQAAAAAAAAAAAAA=",
    ]),
  },
  {
    name: "pkcs1v15",
    description: "the key is transported with RSA PKCS #1 v1.5 padding",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggE8MIIBOAIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwDQYJKoZI",
    "hvcNAQEBBQAEggEAZCSTxUYWb1SgnRGHm/jv9aB00qx+H7E75vfR9OozWDl97LXauiS53Ztw29s++4UqxK3Cxtpi7EE8qEd6",
    "GtdctsOrgpi0ZRvxn0AtgOlSdcBvmUbqBz0TmqAVep+m/vDotzLCPYiE1AbVn0Fmk+ctW4cQXQ84GrYMuLiQHhjsEAz3GvU8",
    "TIDeHPGo74Kk1EoSGD5/JOybC59cZu9u4WEOiHVITUqoF4XYXfmRHCyGBBU5bN94gu558Cc3V0myGcayTrY1r+0O+xI48yhd",
    "gGobw4/D7+LcEfo1GoSl9xVrHWtXbkctUHM/C7WjupjQtq7ne9t5EQRp3qEnY0jok0292TCABgkqhkiG9w0BBwEwHQYJYIZI",
    "AWUDBAEqBBAuDL2Kcfqs9gxqOojJ7/7EoIAEILyW3oVy4wUykmA16Epm/OlTIYg0dNd6oedLidrIlk8JBBAYaIn4aT9EJE+2",
    "uzIT88gGAAAAAAAAAAAAAA==",
    ]),
  },
  {
    name: "oaepSha1",
    description: "RSA-OAEP with its default hash, SHA-1",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggE8MIIBOAIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwDQYJKoZI",
    "hvcNAQEHMAAEggEAfVJMdE+/u7u/1SSxDf4TmjnOpUxZE3691jWmzP1cspfxu9fNmajHwt3Mz3l3j9BBUHRBCvMZxOQ0LVQD",
    "ubrOadKShD2ndAIkqdnmY2SFbRgRSSzuVmVXGjsVxIRlynFl+9anIH/gHAvthbalxTbrFOZ3gCjTmemrlQs98g/wVyAAFW0q",
    "4j6QdaaeDHPE7lwOaWlCKD0UE02Wly0i5Uxk1pSlj/UxmkUyI+RY4WyrIE+b0PN1D7v4rt3y+eWfmFY+JcsKyxYzUWy7HLJO",
    "8YX9OIuuuTIwVhv/ui9/GMRztbS3ndIESVCiYh0Xz/19dztiNL4o6vma47d8JZsy7KqBfTCABgkqhkiG9w0BBwEwHQYJYIZI",
    "AWUDBAEqBBA13rjA7OjsWqTPAipxNY4yoIAEIPjRBNZVpUVOxz4nH8nMTqsW5Qt3VFKYhxe9vQUUbhD0BBC5xGnguFB1xaJS",
    "s2R2n80LAAAAAAAAAAAAAA==",
    ]),
  },
  {
    name: "oaepMgf1Sha1",
    description: "RSA-OAEP with SHA-256 but MGF1 left at SHA-1",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggFLMIIBRwIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwHAYJKoZI",
    "hvcNAQEHMA+gDTALBglghkgBZQMEAgEEggEAa6CVgtXM7TWBs/FOc9L7CIKf0y1PyUME9Cj0Tg5fORTjCamUmLCaV2yN+SlJ",
    "tpcy+kfGUMkX0VWzr9o4ptyt2R5B33hYhcgo/fvqMpZ7AemIaSepzejX/qquKsFp+Z+GJB+BuixFCy0zXJgzchF0LflLVYvE",
    "tnsnAtEv9abl/MdixGh56w9Gt1Qu8rxYu1GLpegdMvsfzG0qMHinP/+wXp7oM4Eycua0ooZF/o1aqLbOe6gUOgyqUixoTS2H",
    "O0mlg0dGzhdcRY6NSuiHsP5eIyfreG4XBdLHhaQL5UGax7dO32DdVybuP6AtRxmQXFwj2OULJe0vp0+jhAyhU0qlADCABgkq",
    "hkiG9w0BBwEwHQYJYIZIAWUDBAEqBBB/qZXfrkF47GLRaY128ieioIAEIBcx9/7fPdJPWiQOOKW0LKFibq5lMWahdPb4WJTJ",
    "v0TnBBDuW5ZjmtCZyHtN36mmhFemAAAAAAAAAAAAAA==",
    ]),
  },
  {
    name: "aes128",
    description: "the content is encrypted with AES-128-CBC",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggFnMIIBYwIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwOAYJKoZI",
    "hvcNAQEHMCugDTALBglghkgBZQMEAgGhGjAYBgkqhkiG9w0BAQgwCwYJYIZIAWUDBAIBBIIBAG94kfV7Z2//edPenD0Jscz1",
    "NJZkeAJr8qqVRhamEsuE/IWWJVjU60Wsc1yu89S0GCQ27Sn4s7BBwITD33YjP/wpM2woOi0oULG7NpuRWCk88fguiK0JheVB",
    "9+++Bslq0vAA0euF0KaohlLcRhqyjxwvCpI3y0K0lUVdM6PSoRhB8j5D+JjZ5dmOujQnzs3LCU5Y7By6jqZHBob7euR2kO5T",
    "5Ik0HmcAAZq/z88JqpgBq66RLEUNJx/wDgtXkRn6XcEV6UKkU23X11adc3fTYTHrBGklH5S2z5DY30H70i31sSDE1VZp2weE",
    "MMoXqIA1NKhsu1yH3tuGrJzI4/ceGFAwgAYJKoZIhvcNAQcBMB0GCWCGSAFlAwQBAgQQW1/a04NSjg85hrMlz/oP6KCABCBY",
    "AzcdyayHqvSDvGruZNs0IO2DIFdTjyzMAGdE8moY2wQQj/oN+XYhMkIPTldct7xVYQAAAAAAAAAAAAA=",
    ]),
  },
  {
    name: "aes256Gcm",
    description: "AES-256-GCM, which makes the message an AuthEnvelopedData",
    envelope: fromBase64([
    "MIAGCyqGSIb3DQEJEAEXoIAwgAIBADGCAWcwggFjAgECgCAEMySb2H9Zi5liGUU4i9rfqQtx1oZUNVc2cOQv8sYUdjA4Bgkq",
    "hkiG9w0BAQcwK6ANMAsGCWCGSAFlAwQCAaEaMBgGCSqGSIb3DQEBCDALBglghkgBZQMEAgEEggEAOyaLlx2XQHJYkIJVsqe8",
    "1v+COWShVu6yaQsfdvCeWu1aH2BeAsUgBtSwoiFSNNPIlAxivwwgbvRc6Fx+VXssh/Yf3CRwzxAjeAee92S68/ep7VN0LaeZ",
    "XhN6Rupp4VhNGJLNqCn6009IsedTAz6MSb9kSGpyJy+Ba0OgH535ZNKKdvvywgqnUDlVxb7Dqb2rObElunxjzohnhmGTqETd",
    "ncqIPpQtytYH0nEm3Z1//UGzJ+T4ws9VTxATaWRYMBRETWNm2GKJSZ+xWHdwQ5VzctMgdJHAYcTk9RHODJNn4LH9IrdR91zM",
    "pmQ6JvM+Rrf+K9MGFfBaQjAodADfs7Ll4DCABgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDzErCpYCiiuc2TwNAIBEKCA",
    "BCC4g+cJGQOvHiVw7UU0cYxjkoU9/VeKDsE6lxUDsDLJ7gAAAAAEEAwQGUxL8xst324tTkLFwSUAAAAAAAA=",
    ]),
  },
  {
    name: "twoRecipients",
    description: "a second recipient",
    envelope: fromBase64([
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggLOMIIBYwIBAoAgBDMkm9h/WYuZYhlFOIva36kLcdaGVDVXNnDkL/LGFHYwOAYJKoZI",
    "hvcNAQEHMCugDTALBglghkgBZQMEAgGhGjAYBgkqhkiG9w0BAQgwCwYJYIZIAWUDBAIBBIIBAH5Eezn4geU82SuQSZM9oYo6",
    "tk4bdxVWWuMD2ek81Wh+7l2JjgyS/AIfSRhqkhh7KdMeNs1ghB6UvkXym11i2qUEgGAC5FLYFUgQZD83nieKdK8FTiEHs7QH",
    "VGwbjeMmh0wz3JnhF3I8/HrMifi+g1q/Jvp1SFm0S+f/OIrOhH1OcaDH9B+Clh0mOgJ62IN45qweaiC8AEKi6UdEsLz12POW",
    "G9D1ypo/vnqQM4cxtcxTOCtmt0j3UDY+MqLT+RHMxYTecvbNVykUUFuCGrts1sVrSjWqz/sDTlRNOjhU3ywJxVe3YmxJp4Nq",
    "qi5HeJrAR4x9caBwp1LKVr95Y5xdo90wggFjAgECgCCCPu2bS1+prvx5DSMmXK6bYEVSvlu/KPvb4FZlJLJ6oDA4BgkqhkiG",
    "9w0BAQcwK6ANMAsGCWCGSAFlAwQCAaEaMBgGCSqGSIb3DQEBCDALBglghkgBZQMEAgEEggEAj8L6dJkIX9LFEv/kotwOobXz",
    "V02DN6EiJ8+cY3MZhcuTiAcunAgePMOLbmDXDuQwpLCznz1WVu1Q/WixW2wYVEz0HoVjw2YZmEKbwheNTlY1ZNGwiynChCR+",
    "70XJiX8u4UdaEKYU65/WbdCnacOn6Jq6Q6g6wRw/AQsKXyJTOjA4fsPGlNnkxlw6+VdDkem2P9zJ2Yyu7JcYd23+vS0odc9r",
    "rXo4v2mSx4T8AKjJgRi963xcsHX/iU//lBoQaInf4SBTC9ewBhVPP5+uTQ8KNTtgKLlDjKuCJSvKpFp6ajartZF5Y6GYODbY",
    "9V+YG9w2yrOoIj/3YTis8Gyf81F4SjCABgkqhkiG9w0BBwEwHQYJYIZIAWUDBAEqBBAfPE7y1mNMNwCvYCobPSTaoIAEIMq+",
    "WB6wULczWs+MutYXSbrmMXvzwRxm6Q9qyo8O7UMpBBA5IMdmU201VsypeGiPv1gOAAAAAAAAAAAAAA==",
    ]),
  },
];

/**
 * What AWS KMS itself answered on 2026-11-24 (us-east-2): `Decrypt` of a known 32-byte value
 * that was encrypted to the public key of an `RSA_4096` KMS key, with the attestation document
 * of a Nitro enclave and `KeyEncryptionAlgorithm: RSAES_OAEP_SHA_256`. The recipient key pair
 * was made for this one call and protects nothing else.
 */
export const LIVE_KMS_RESPONSE = {
  envelope: Buffer.from(
    "MIAGCSqGSIb3DQEHA6CAMIACAQIxggFrMIIBZwIBAoAg8FEbw3Dmhwu3/3o+Dqb1qgDpHDualLDaMKEMDBr1+U8wPAYJKoZIhvcN" +
    "AQEHMC+gDzANBglghkgBZQMEAgEFAKEcMBoGCSqGSIb3DQEBCDANBglghkgBZQMEAgEFAASCAQC3mWPxXaP+b/JO69lPP5uLSTGb" +
    "gnnaxF0X5WIU9ke6pqOGqz7qR6sSD+OV/UTfpdUagMJAD0LVoKThp9Wc8viBMvxkwaGFdgXoA87X5UnXTMYoD8Q5I6fF9aynlCoF" +
    "udgI8qJVHU9J/Y8+wWLIh39J9YZJtrulJj35NPJLL+12nkTOf9bdFR9Hx+di0JcD7omierFVWT6/z7qLccRWTMpjXdHhZ2iRnvEw" +
    "ndczXcPAStcT+q6mO1A/otLu9ZYdecF/32c777P76KButAthSin319NscAoObgk530vKfyL1vso82KBMbmz+QTivxb49Ltl8bCzZ" +
    "g0z8cE75uZIT69QdMIAGCSqGSIb3DQEHATAdBglghkgBZQMEASoEEEpT0Gs0jhTnePOnz44ZUmWggAQwl/rzqLp9mBet8UNusVbG" +
    "2IxOPGJhxvWuodPy5cwxK++9GHwmwpA0rEYnf8zDKrm2AAAAAAAAAAAAAA==",
    "base64"
  ),
  plaintext: Buffer.from("ea34f0862dd418cf713b79ee0f6ec8aa88234def6ec05b4bcdb1713d9046942d", "hex"),
  recipientPrivateKeyPem: [
    "-----BEGIN PRIVATE KEY-----",
    "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQDKKm0lgeKxg+2T",
    "t0SKc8J65V+bTQACz0sd7xKgS4n73Q/KjgxD6L6al0FILsZYVQyMIpUefNfWGB9o",
    "BfRHZzoSGjhcZRgU3skqA9W90BkO9K2R8vSLyZvfWmq5+bjiPtLnVyXlLtn6bc85",
    "Y8PWr+JTpWxdVX+7aShrBrtU/BK6M+G7M99Yph0AZzSHcA+b4zZZRZWI/jPIIg+W",
    "Y8oCOQsRP6dP1GJ67A5rJj5YGQt9rMrtPUeM8wxzilQpVQBNqI5oafZ88J5XULP2",
    "nl+c+ziHZKRyruwPiYHBB5JFyf/aTkFMeiAeeejr//A/6G7COHZCQY4RNf4Qp4Yh",
    "UAeaUj9LAgMBAAECggEAIYUeqx0PFk8r7Csd7TWREHQfAblRqtBDbIeATMhZl5jU",
    "DnS2VJLZpPjhSnOe+snB69ZWvUMGkn6rbmxWUCSDJ2SQ5cOeq48znDNzPtFV5k9B",
    "cYqZa41ruoExDab54GF5nKwBd4To1YdcLZrSFN2oJtBYgwfdxu2CVcSRo7Sr8j1u",
    "bxDfp7g/3Jv+AcPLYLDMdw3slKo+X+YnZSrJ6stkil1yy4B5wIcMlcicSUXFrQA5",
    "2XOWznxWjZDEOSeEvARCxEQr+KwT07gTb+PI9pZMmfHYmPvCMmqCc3VwSVbBH5ek",
    "FOrmskOs+V2K9Xzslbq7k01iSbLwcXt2ulUNOzhdGQKBgQDu6egfy68NKz+FBWyo",
    "5i8ladEWL0pHkXSH4AqSVlB7ULf9Fe4TzJCZqXDVOgD63ccss/k3aA8cnBnlEKgb",
    "CB43ZcowqGugAk0BEvBv0N/FZgqEnt6fhYXwH+lDveh0Fa9C1ANxQ4VTKBXbqS6T",
    "B1JqEjSNCO+sfC8Ez3r5F6qW5QKBgQDYn7p1ZX+GhLRXhUzu8KjZMLxaaWWyseEF",
    "7xMCeCpipm9HEUcM43jGywaJz/aOsbW547p+9sIpA4Cx1UNwtGzFRQnUbrxQYI+G",
    "kV3tCjvm2Kt5+98M7vylSUL4d5XI91df3bR0uzhz8QKE6Nb5vJhh0OWdfFg0V1ZY",
    "9cTTs2BqbwKBgQCcen8aNCHXEjhsO31Lsle2vXPAgAC6lz4nsEm8RuQ3oEqhbLee",
    "KCGdQykvvundZVyKnuXfsDwVlPgw25P/AHYp+nVPIUA8cMVWqrznv3qQo6DH8/YD",
    "rURoXb4+LCgPwBQmRQ5sJLkyGdMXJ9vlWKpV5s6cgPnZkwyIrgvxEdsdMQKBgExd",
    "Kn7+E9GY8HY18KP+xJcj/hIlO4ud90R/PgVN1StHnsy/w3tAqS/zHE/ytukgrn5k",
    "UDc3x8Rrjq+iDY8qm3mDV+7CRrJTB+WZUzIfvHQph3GOH9hQW1HtHKW4il35C50o",
    "69eGtGTy3j96UWZiXJmG6Zr13aY975uWsBctEd0TAoGBAMdFYt1gbosCJNKjARhL",
    "bETcVyRf0NWlflJF1dBaHOI4nNZklYPq2ElQx8Mp/W5HplFurUyHxyDTiQlTGBj7",
    "AdOVLtbOGkFDrTpDkiNTJOFLqJtctyt9vd27g5cv9p28On9nVQO4zwNt/alnhVDs",
    "PTO5PjE2Z32Pvz6EA21XXegU",
    "-----END PRIVATE KEY-----",
  ].join("\n"),
};
