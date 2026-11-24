# Running on AWS Nitro

Specification: [05a](../specs/remote-signer/05a-tee-aws.md). This page is the procedure.

**Status 2026-11-24:** nothing here has run in an enclave. The images build and the parent files run on Amazon Linux 2023 in Docker; the forwarder, datagram relay and stop request pass over vsock loopback. KMS key release is built (asymmetric KMS key, bundle made on an air-gapped machine) and has run against a fake KMS only. A signer cannot finish booting on Nitro yet (no networked store), so the first hardware run is the **probe**, and the second is [key release](#key-release-with-aws-kms), which ends at the store.

## Parent instance

| Need                                                                    | Check                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Nitro instance with enclave support, Amazon Linux 2023, arm64 or x86_64 | `ls /dev/nitro_enclaves`                                           |
| `nitro-cli` and the allocator, memory and CPUs reserved for the enclave | `nitro-cli --version`, `systemctl status nitro-enclaves-allocator` |
| Docker with BuildKit                                                    | `docker buildx version`                                            |
| This repository at the commit under test                                | `git rev-parse HEAD`                                               |

## Build

From the repository root, on the parent (the image architecture must be the instance's):

```bash
# Enclave image → EIF. Record the three measurements it prints.
docker build --target enclave-probe -t remote-signer-probe .
nitro-cli build-enclave --docker-uri remote-signer-probe:latest --output-file probe.eif

# The forwarder: the same executable with its own Node.js, as files
sudo docker build --target parent --output type=local,dest=/opt/remote-signer .
/opt/remote-signer/bin/remote-signer --help
```

| Target          | For                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `enclave-probe` | The hardware probe                                                                                      |
| `enclave`       | The signer. Builds; on Nitro it opens its bundles and then stops at the store (no networked store yet). |
| `parent`        | The forwarder's files                                                                                   |

These images are **not reproducible** and use the stock `nitro-cli` kernel: their measurements are for testing only.

## Run the probe

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro --probe \
  --nitro.eif probe.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --port 9000
```

The forwarder connects the enclave to whatever it asks for. Replace `<region>` below.

Expected log, in this order: `This is the probe image`, `Probe ready port=9000, tee=nitro`, `Forwarder ready host=127.0.0.1, port=9000, tee=nitro`. The first two come from inside the enclave, over vsock.

| #   | In a second shell                                                                                                | Expected                                                                                     | Shows                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | `curl -s localhost:9000/`                                                                                        | `"tee": "nitro"`, `"nsmDevice": true`, a kernel version, a clock source                      | Inbound path; Node runs on this kernel; what clock and entropy source the enclave has                       |
| 2   | `curl -s 'localhost:9000/attest?nonce=0a0b0c'`                                                                   | `"ok": true`, `"format": "nitro-cose"`, a base64 `document` of a few kB                      | The addon reaches `/dev/nsm`                                                                                |
| 3   | `curl -s 'localhost:9000/tcp?host=kms.<region>.amazonaws.com&port=443'`                                          | `"verified": true`, `"protocol": "TLSv1.3"`                                                  | Outbound TCP; TLS ends in the enclave; the enclave clock is inside the certificate's validity               |
| 4   | `curl -s 'localhost:9000/udp?host=169.254.169.123&port=123'`                                                     | `"ok": true`, `"isServerReply": true`, `"originMatches": true`, small `serverMinusEnclaveMs` | Datagram relay; enclave clock against Amazon Time Sync (`169.254.169.123`, EC2 user guide; unauthenticated) |
| 4b  | `curl -s 'localhost:9000/tcp?host=time.cloudflare.com&port=4460'`, then `/udp?host=time.cloudflare.com&port=123` | `"verified": true`; a server reply                                                           | NTS key exchange and NTP are reachable from this network (08)                                               |
| 5   | `nitro-cli describe-enclaves`                                                                                    | One enclave, `"State": "RUNNING"`, `"Flags": "NONE"`                                         | Not in debug mode                                                                                           |
| 6   | Ctrl-C in the first shell, then `nitro-cli describe-enclaves`                                                    | Forwarder exits 0 within seconds; `[]`                                                       | Stop request: the enclave ended by itself                                                                   |
| 7   | Start again, `kill -9` the forwarder, wait 10 s, `nitro-cli describe-enclaves`                                   | `[]`                                                                                         | A signer does not outlive its forwarder                                                                     |

Keep the output of 1, 2 and 4, and the measurements from `build-enclave`: they answer open items O1, O4, O5, O8, O13, O14 of 05a.

Check 2 against the build: the document is a COSE_Sign1 structure whose payload holds `pcrs` (05a "Attestation"). PCR0, PCR1 and PCR2 must equal the measurements `build-enclave` printed.

## Key release with AWS KMS

Specification, sources and the format of KMS's answer: [04](../specs/remote-signer/04-secrets.md) "`aws-kms`" and "`aws-kms-nitro`". This run answers open items O15, O2 and O9 of 05a. It uses a key and a bundle made for the test: no real validator key.

The model: the KMS key is an RSA key pair whose private half never leaves KMS. Its public key is exported and carried to a machine with no network, where the validator keys are generated and encrypted into **one bundle**. The bundle is carried back and uploaded. In the enclave, the signer makes an RSA key pair of its own, gets an attestation document for it from the hypervisor, and calls KMS `Decrypt` with it through the forwarder, signed with the parent's instance-role credentials. KMS checks the document against the key policy and returns the bundle's data key encrypted to the enclave's key.

**Not verified:** AWS's documentation does not say whether KMS accepts an attestation document on `Decrypt` with an asymmetric key, or applies the `kms:RecipientAttestation` conditions to it (05a O15). This run is what finds out. The messages that would show it does not are marked O15 in step 7.

| Who                                     | Can                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Anyone with the public key              | Make a bundle that KMS will release to the enclave. Not read any bundle.                             |
| The parent instance (it has the bundle) | The same: the public key is not a secret and is in no way protected. Not read the operator's bundle. |
| The enclave with the measured image     | Read the one bundle it is started with                                                               |
| Whoever can change the key policy       | Give themselves `kms:Decrypt` and read every bundle (decision D-m)                                   |

Because anyone can make a bundle, the signer accepts exactly one per start: with two, it could not tell the operator's from one the parent added. Everything the signer needs goes into that one bundle.

### 1. Measurements

On the parent, or wherever the image is built:

```bash
docker build --target enclave -t remote-signer-enclave .
nitro-cli build-enclave --docker-uri remote-signer-enclave:latest --output-file signer.eif   # prints PCR0, PCR1, PCR2
nitro-cli describe-eif --eif-path signer.eif                                                 # the same three, later

# PCR3: SHA-384 of 48 zero bytes followed by the ARN of the parent's IAM role (AWS, "Cryptographic attestation")
ROLE_ARN="arn:aws:iam::<account>:role/<parent instance role>"
python3 -c "import hashlib,sys; h=hashlib.sha384(); h.update(b'\0'*48); h.update(sys.argv[1].encode()); print(h.hexdigest())" "$ROLE_ARN"
```

The role ARN is the role's, not the instance profile's and not the assumed-role ARN of a session.

### 2. KMS key and policy (connected machine)

An RSA-4096 key for encryption and decryption, in the parent's region. Run this as the administrator named in the policy, on a machine that is not the parent.

`key-policy.json`. `<measurements>` is one of the two blocks below.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "Release to the attested enclave",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<account>:role/<parent instance role>" },
      "Action": "kms:Decrypt",
      "Resource": "*",
      "Condition": {
        "StringEqualsIgnoreCase": { "<measurements>": "..." }
      }
    },
    {
      "Sid": "Administer the key and export its public key",
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::<account>:role/<key administrator>" },
      "Action": [
        "kms:DescribeKey",
        "kms:GetPublicKey",
        "kms:GetKeyPolicy",
        "kms:PutKeyPolicy",
        "kms:ScheduleKeyDeletion",
        "kms:CancelKeyDeletion"
      ],
      "Resource": "*"
    }
  ]
}
```

Production measurements (enclave started without `--debug-mode`):

```json
"kms:RecipientAttestation:ImageSha384": "<PCR0>",
"kms:RecipientAttestation:PCR1": "<PCR1>",
"kms:RecipientAttestation:PCR2": "<PCR2>",
"kms:RecipientAttestation:PCR3": "<PCR3>"
```

Debug-mode measurements, as AWS documents them. A debug enclave reports every PCR as zeros (AWS, "Cryptographic attestation"), and AWS's own tutorial pins that value for a first test (`aws-nitro-enclaves-sdk-c`, `docs/kmstool.md`). It releases the key to **any** image started in debug mode on that role: a throwaway key and a test bundle only. The forwarder cannot use it today: it has no way to launch in debug mode (step 6).

```json
"kms:RecipientAttestation:ImageSha384": "000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"
```

```bash
aws kms create-key --region <region> --key-spec RSA_4096 --key-usage ENCRYPT_DECRYPT \
  --description "remote-signer key release test" --policy file://key-policy.json
# → KeyMetadata.Arn is the key ARN below
```

| Rule                                                                                  | Why                                                                                                                                |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| The parent's role gets `kms:Decrypt` with the measurement conditions and nothing else | `kms:Decrypt` is the only use of the private key. Unconditioned, the parent could read the bundle.                                 |
| No statement for the account root (`arn:aws:iam::<account>:root`)                     | That statement lets IAM policies grant any action on the key, including an unconditioned `kms:Decrypt` (AWS, "Default key policy") |
| `kms:GetPublicKey` is not worth guarding                                              | The public key only encrypts. It travels on a removable medium and nothing in this procedure treats it as a secret.                |
| The key administrator is the principal that creates the key                           | KMS refuses a policy that would lock its caller out of `PutKeyPolicy`, unless `BypassPolicyLockoutSafetyCheck` is set              |
| The administrator can still change the policy and so release the key                  | Locking that down is decision D-m (05a "Locking the policy"). Not for a first test.                                                |
| Values in one condition key are alternatives, keys are all required                   | Two measurements per key during an upgrade                                                                                         |

### 3. Export the public key and take its fingerprint (connected machine)

```bash
aws kms get-public-key --region <region> --key-id <key ARN> > public-key.json
remote-signer bundle fingerprint public-key.json
# SHA-256 of the DER public key: <64 hex digits>
# KMS key named in the file:     <key ARN>
```

The fingerprint is the SHA-256 of the key as KMS returns it (DER `SubjectPublicKeyInfo`). Without `remote-signer`, the same value:

```bash
aws kms get-public-key --region <region> --key-id <key ARN> --query PublicKey --output text | base64 --decode | openssl dgst -sha256
```

- **Write the fingerprint down on paper.** It must reach the air-gapped machine by another way than the file: read and typed, not copied onto the same medium.
- It is what stands between a swapped or damaged file and a bundle encrypted to somebody else's key. Whoever holds the private half of a wrong key reads every validator key in the bundle.
- The connected machine is trusted for this one answer. To depend on it less, take the fingerprint a second time by another path and compare: another machine and session, or the KMS console (the key's **Public key** tab, **Download**; `bundle fingerprint` reads PEM and DER; the format of the console's download is not verified).

Copy `public-key.json` to the removable medium. Nothing on it is secret.

### 4. Make the bundle (air-gapped machine)

The machine has `remote-signer` and no network. No AWS credentials are needed, and none should be there.

```bash
remote-signer bundle fingerprint /media/usb/public-key.json    # must equal the fingerprint on paper

# Generate the validator keystores here, with the tool of your choice, then:
remote-signer bundle create --out signer-bundle.json \
  --keyRelease.type aws-kms \
  --keyRelease.keyArn <key ARN> \
  --keyRelease.publicKey /media/usb/public-key.json \
  --keyRelease.publicKeySha256 <the fingerprint, typed from paper> \
  --network hoodi --store.type memory --api.generateTokens \
  --api.tls.cert cert.pem --api.tls.key key.pem \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt
remote-signer bundle inspect signer-bundle.json    # keyRelease: type aws-kms, keyArn, encryptionAlgorithm
```

- `bundle create` refuses the public key file unless its fingerprint is the one typed, and unless it is an RSA-4096 key of that key ARN for `RSAES_OAEP_SHA_256`.
- One bundle holds everything: keys, network, store, TLS certificate and key, tokens. The bearer tokens are printed once: note them.
- `--store.type memory` is refused later on purpose: it is where this test run ends.
- Copy `signer-bundle.json` to the removable medium. It is ciphertext: only KMS can unwrap it, and KMS only for the attested image.

### 5. Carry the bundle back and upload it

Copy `signer-bundle.json` from the medium to the parent instance (or to the bundle location, once a remote source exists). The parent sees the file and can do nothing with it but pass it on.

### 6. Start

```bash
/opt/remote-signer/bin/remote-signer start --tee nitro \
  --nitro.eif signer.eif --nitro.memory 4096 --nitro.cpus 2 --nitro.cid 16 \
  --bundle ./signer-bundle.json --port 9000
```

`start` never launches the enclave in debug mode, so this run needs the production measurements. The enclave's log reaches this terminal through the forwarder either way: debug mode is not needed to see why key release failed.

Expected log, in this order:

| Line                                                                         | Meaning                                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Read the instance role credentials for the signer role=…, expiration=…`     | The forwarder read them from the metadata service and will send them to the enclave                                                              |
| `Opened the bundles bundles=1, keys=<n>`                                     | **Key release worked**: KMS accepted the attestation document with the asymmetric key (O15), and the signer parsed and decrypted its answer (O2) |
| `✖ Store type memory loses slashing protection at every restart. Tests only` | The expected end of this run. With a `file` store: `Store type file is not available with --tee nitro`.                                          |

Then, in CloudTrail (event `Decrypt`, source `kms.amazonaws.com`): `additionalEventData.recipient` shows `attestationDocumentEnclaveImageDigest` and `attestationDocumentEnclavePCR1`…`PCR4` as KMS read them (AWS KMS, "Monitoring requests for Nitro enclaves"). Compare them with step 1. If that block is missing from the event, KMS did not treat the request as attested: a finding for O15.

### 7. When key release fails

Every message starts with `Bundle <uri>:`. **O15** marks the messages a first run would show if KMS does not support attestation with an asymmetric key; each of them ends with `KMS may not support attestation with an asymmetric key: not verified, see 05a O15`.

| Message                                                                                                                                               | Meaning                                                                                                                                                                                                                                                                                                                                                       | Do                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key release aws-kms-nitro allows one bundle per start, and N were given`                                                                             | More than one `--bundle`. Nothing was sent to KMS.                                                                                                                                                                                                                                                                                                            | Make one bundle with everything in it (step 4)                                                                                                    |
| `Bundle key release aws-kms needs AWS credentials`                                                                                                    | The launch configuration carried none                                                                                                                                                                                                                                                                                                                         | Start without `--nitro.credentials none`; the instance needs an IAM role                                                                          |
| `Bundle encryptedDataKey must be 512 bytes for aws-kms`                                                                                               | Not a bundle made by `bundle create` for an RSA-4096 key                                                                                                                                                                                                                                                                                                      | Make the bundle again                                                                                                                             |
| `Forwarder refused kms.<region>.amazonaws.com:443: …`                                                                                                 | The parent could not connect to KMS                                                                                                                                                                                                                                                                                                                           | Security group, route or VPC endpoint (firewall-settings); probe check 3                                                                          |
| `AWS KMS Decrypt failed: … certificate …` or `… does not match certificate's altnames`                                                                | TLS to KMS failed inside the enclave: wrong server behind the name, or the enclave clock is outside the certificate's validity                                                                                                                                                                                                                                | Probe checks 3 and 4                                                                                                                              |
| `AWS KMS Decrypt failed: AccessDeniedException: …` **(O15)**                                                                                          | The policy did not match. In the usual order of causes: a PCR differs (another build, another architecture, a debug enclave against a production policy); PCR3 was computed from the wrong ARN; the principal is not the instance role; the key ARN is another key. If all of those are right: KMS does not evaluate the attestation conditions for this key. | CloudTrail shows the PCRs KMS saw, if any. Compare with `describe-eif` and step 1.                                                                |
| `AWS KMS Decrypt failed: ValidationError …`, `InvalidKeyUsageException`, or any error not in this table **(O15)**                                     | KMS refused the request itself. How KMS reports an attestation document it does not accept (signature, age, public key size), or a `Recipient` it does not support for this key, is **not verified**: whatever it says is the finding for O15, O9 and O4                                                                                                      | Keep the full message                                                                                                                             |
| `AWS KMS returned the data key in plaintext to an attested request` **(O15)**                                                                         | KMS answered without binding the answer to the enclave. Either the policy allows the role without attestation, or KMS ignored the document. The parent can read the bundle the same way.                                                                                                                                                                      | Keep the message. Check that the `kms:Decrypt` statement carries the `kms:RecipientAttestation` conditions and that no other statement grants it. |
| `AWS KMS returned no CiphertextForRecipient` **(O15)**                                                                                                | KMS answered without the encrypted data key                                                                                                                                                                                                                                                                                                                   | Keep the message                                                                                                                                  |
| `AWS KMS Decrypt failed: InvalidCiphertextException`                                                                                                  | KMS's private key does not decrypt the wrapped data key: the bundle was made with another public key, or is damaged                                                                                                                                                                                                                                           | Make the bundle again; check the fingerprint (steps 3, 4)                                                                                         |
| `AWS KMS Decrypt failed: IncorrectKeyException` / `NotFoundException` / `DisabledException` / `KMSInvalidStateException`                              | The header names a key that does not exist in that region, is disabled, or is pending deletion                                                                                                                                                                                                                                                                | `bundle inspect`; the key's state                                                                                                                 |
| `AWS KMS Decrypt failed: ExpiredTokenException` / `UnrecognizedClientException` / `IncompleteSignature`, or a message about the signature or its time | The credentials are wrong or old, or the enclave clock is off: a request signature carries a timestamp. The exact error for a wrong clock is **not verified**.                                                                                                                                                                                                | Restart the forwarder (it reads fresh credentials); probe check 4 for the clock                                                                   |
| `KMS recipient envelope … (at byte N). Structure: <n> bytes: 0:30/open 2:06/9=… …`                                                                    | **The finding for O2**: KMS's answer is not the structure the parser was written against. The outline lists each element as `offset:tag/length`, with object identifiers. It contains no key material.                                                                                                                                                        | Keep the whole line. The parser (`src/bundle/cms.ts`) is then changed to that structure, with the outline as a new test vector.                   |
| `KMS recipient envelope is not encrypted to this signer's key` / `content does not decrypt`                                                           | The structure parsed but the cryptography did not: KMS encrypted with other parameters than RSA-OAEP with SHA-256 and MGF1-SHA-256, or AES-256-CBC                                                                                                                                                                                                            | Keep the line; a finding for O2                                                                                                                   |
| `Bundle key release aws-kms-nitro needs nitro-cose attestation`                                                                                       | The platform is not a Nitro enclave                                                                                                                                                                                                                                                                                                                           | —                                                                                                                                                 |
| `Bundle decryption failed: wrong key or modified bundle`                                                                                              | Key release worked; the bundle's payload was changed after it was made                                                                                                                                                                                                                                                                                        | Make the bundle again                                                                                                                             |

Messages of `bundle create` on the air-gapped machine:

| Message                                                                                                     | Meaning                                                                                   |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Public key file has fingerprint …, not the expected one. Do not use this file`                             | The file on the medium is not the key whose fingerprint was typed. Stop and find out why. |
| `Public key file is of KMS key …, not of …`                                                                 | The file is the output of `get-public-key` for another key than `--keyRelease.keyArn`     |
| `KMS key spec must be RSA_4096 …` / `key usage must be ENCRYPT_DECRYPT …` / `Public key must be RSA-4096 …` | The KMS key was not created as in step 2                                                  |

After the run: schedule the test key for deletion, and delete the test bundle.

## When it does not start

| Symptom                                                  | Look at                                                                                                                                                                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nitro-cli run-enclave failed`                           | The lines that follow are `nitro-cli`'s own error output. Usual causes: allocator memory below `--nitro.memory`, CID in use.                                                                                                                              |
| `The signer did not accept connections within 120000 ms` | The enclave booted but the probe did not come up. Run it by hand with a console: `nitro-cli run-enclave --eif-path probe.eif --cpu-count 2 --memory 4096 --enclave-cid 16 --debug-mode --attach-console`. Debug mode zeroes the PCRs: for diagnosis only. |
| Console shows the kernel, then nothing from Node         | Node on the stock kernel (O14). The kernel line is the finding.                                                                                                                                                                                           |
| `No forwarder is listening on port 5002` on the console  | The enclave started without the forwarder, or with another CID than `--nitro.cid`                                                                                                                                                                         |

## Without hardware

The executable has no stand-in for the enclave. The tests have one: `--tee mock` on the test executable runs the same forwarder with the probe, or the signer, as a child process over unix sockets.

```bash
node --import tsx packages/remote-signer/test/utils/mock/cli.ts start --tee mock --probe --port 9000
```
