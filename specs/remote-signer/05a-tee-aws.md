# 05a — TEE on AWS (Nitro Enclaves)

How the `nitro` platform of [05](./05-tee.md) works on AWS, end to end. Checked 2026-11-18. Decisions D-a, D-d, D-g, D-i applied 2026-11-22 ([TODO](./TODO.md)). Key release built 2026-11-24 ([04](./04-secrets.md) "`aws-kms-nitro`"): asymmetric KMS key, bundle made offline, one bundle per signer.

- `[A#]` = primary source, listed in [Sources](#sources).
- **Unverified** = not confirmed from a primary source or a test; each is in [Open items](#open-items).
- Nothing here has run on Nitro hardware.
- Where this document departs from 04 / 05 as written, see [Differences from 04 and 05](#differences-from-04-and-05). Those specs are not edited yet.

## Model

An enclave is a second virtual machine carved out of an EC2 instance (the **parent**) by the Nitro Hypervisor. It is not a container and does not run inside the parent's OS.

| Fact | Source |
| --- | --- |
| "An enclave is a virtual machine with its own kernel, memory, and CPUs. It is created by partitioning memory and vCPUs from a Nitro-based parent instance." | [A1] |
| "The enclave's isolated vCPUs and memory can't be accessed by the processes, applications, kernel, or users of the parent instance." | [A1] |
| No external network, no persistent storage, no interactive access | [A1] [A2] |
| Only channel: vsock to the parent. "The CID used by the parent instance is always `3`." | [A1] |
| "Enclaves can communicate only with the parent instance. Enclaves running on the same or different parent instances cannot communicate with each other." | [A2] |
| Up to four enclaves per parent | [A2] |
| Parent stopped or terminated → its enclaves are terminated | [A2] |
| The enclave ends when the parent process holding its descriptor exits (the driver sends a stop request on release) | [A12] |
| No extra charge | [A2] |

```mermaid
flowchart LR
  VC["Validator client"]
  KMS["AWS KMS"]
  ST["Slashing store"]
  SRC["Bundle source"]

  subgraph parent["Parent EC2 instance (untrusted)"]
    FWD["Forwarder"]
    CLI["nitro-cli"]
  end

  subgraph enclave["Enclave VM (measured: PCR0, PCR1, PCR2)"]
    BOOT["Kernel with NSM driver, init"]
    SIG["node: remote-signer enclave"]
    ADD["Native addon: vsock, NSM"]
  end

  HV["Nitro Hypervisor (NSM)"]

  VC -- "TCP, TLS ends in signer" --> FWD
  FWD <-- "vsock" --> ADD
  ADD --- SIG
  FWD -- "TCP, ciphertext only" --> KMS
  FWD --> ST
  FWD --> SRC
  CLI -- "run-enclave" --> HV
  HV -- "boots" --> BOOT
  ADD -- "/dev/nsm" --> HV
```

## Trust boundary

| Component | Trusted | Why |
| --- | --- | --- |
| Nitro Hypervisor, NSM, AWS attestation PKI | Yes | Root of trust [A4] |
| AWS KMS, and whoever can change the key policy | Yes | Enforces the measurement (04) |
| Kernel (NSM driver built in), `init`, root filesystem (Node, signer, addon, CA roots) | Yes | Measured into PCR0–2 |
| Parent OS, root on the parent, forwarder, `nitro-cli`, `LaunchConfig`, network, DNS | No | Can deny service, delay, drop, replay. Cannot read or forge: TLS ends in the signer. |
| Bundle storage | No | Authenticated ciphertext (04) |
| Slashing store | Yes, for safety | Authenticated by TLS and bundle credentials (03) |

Not measured: the parent, the forwarder, launch flags, vsock traffic, CPU count, memory size (image research §1).

## Image (EIF)

One file. The parent's kernel is not shared, so the image carries its own.

| Part | Content | Origin | PCR |
| --- | --- | --- | --- |
| Kernel | `bzImage` (x86_64) / `Image` (aarch64) | Own build (D-d, [Kernel](#kernel)) | 0, 1 |
| Command line | AWS x86_64 blob: `reboot=k panic=30 pci=off nomodules console=ttyS0 i8042.noaux i8042.nomux i8042.nopnp i8042.dumbkbd random.trust_cpu=on`. Ours: set with the kernel (TODO 38). | AWS blob [A9] | 0, 1 |
| Ramdisk 0 | AWS blob: `init`, `nsm.ko`. Ours: `init` only, the driver is built into the kernel ([Kernel](#kernel)). | AWS `init` [A11] | 0, 1 |
| Ramdisk 1 | `rootfs/` (our filesystem), `cmd`, `env` | Our OCI image | 0, 2 |
| Metadata | Build time, tool versions | Builder | None |

Measurement [A3] [A10]:

```
PCR0, PCR1, PCR2 = SHA384( 0x00 * 48 ‖ SHA384(input) )
PCR3             = SHA384( 0x00 * 48 ‖ role ARN )        ; raw string, no inner hash
PCR4             = SHA384( 0x00 * 48 ‖ instance ID )     ; raw string, no inner hash
```

| PCR | Input | Known at |
| --- | --- | --- |
| 0 | kernel ‖ cmdline ‖ all ramdisks | Build |
| 1 | kernel ‖ cmdline ‖ ramdisk 0 | Build |
| 2 | ramdisk 1 | Build |
| 3 | IAM role of the parent | Deploy |
| 4 | Instance ID of the parent | Launch |
| 8 | EIF signing certificate. Signed EIFs only. Not used. | — |

- `--debug-mode` or `--attach-console` → all PCRs zero [A3]. Key release then fails against a policy that pins the real measurements; a policy that pins zeros releases to any debug enclave ([Key policy](#key-policy)). Never used with real bundles.
- Root filesystem: Node 24, bundled `remote-signer`, `@lodestar/native-nitro` (stripped), explicit CA roots. No shell, no package manager.
- Built with `eif_build`, not `nitro-cli build-enclave`; reproducible; details in the image research §7. No spec yet (TODO 27).
- Architectures: x86_64 and aarch64 give different PCRs. One measurement set per architecture.

## Boot inside the enclave

```mermaid
sequenceDiagram
  participant P as Parent (nitro-cli, forwarder)
  participant I as init (ramdisk 0)
  participant S as remote-signer enclave
  P->>I: hypervisor boots kernel, kernel starts init
  I->>P: vsock CID 3 port 9000: heartbeat byte 0xb7, echoed back
  I->>I: read /env and /cmd, pivot into /rootfs
  I->>S: execvpe(cmd)
  S->>P: vsock CID 3 CONFIG_PORT: read LaunchConfig
  S->>P: vsock CID 3 LOG_PORT: log stream
  S->>S: boot steps of 06 (bundle, key release, store, Signer.init)
  S->>S: listen vsock port = API port
  P->>S: probe vsock cid:port, then open TCP listeners
```

| Step | Detail | Source |
| --- | --- | --- |
| Heartbeat | `init` connects to CID 3 port 9000, writes one byte, reads it back. `nitro-cli` listens there. The forwarder must not use parent vsock port 9000. | [A11] [A12] |
| NSM driver | `init` loads `nsm.ko` if the file exists and returns silently if it does not (`init_nsm_driver`: `ENOENT` → `return`). With the driver built in, `/dev/nsm` comes from the kernel. | [A11] |
| Command and environment | From `/cmd` and `/env` in ramdisk 1 → inside PCR2. The parent cannot pass arguments. | [A11], image research §1 |
| Exit | When the command exits, `init` calls `reboot()` | [A11] |
| Entry point | `remote-signer enclave` (06, hidden command) | 05 |

Everything per-deployment arrives after boot as `LaunchConfig` (untrusted) or inside a bundle (authenticated).

## Parent instance

| Requirement | Value | Source |
| --- | --- | --- |
| Instance type | Nitro-based; AWS lists the supported families. Most `.large` x86 sizes and `.metal` are excluded. | [A2] |
| Enclave support | Enabled at instance launch | [A2] |
| vCPUs | With multithreading: enclave takes an even number, parent keeps ≥ 2. Without (Graviton): parent keeps ≥ 1. | [A6] |
| Memory | Enclave ≥ 64 MiB, carved from the parent. The root filesystem is a ramdisk, so enclave memory holds the unpacked image plus the Node heap. | [A6] |
| Allocator | `nitro-enclaves-allocator.service`, `/etc/nitro_enclaves/allocator.yaml` (`memory_mib`, `cpu_count`). Enclave size ≤ what is preallocated. Default 512 MiB, 2 vCPUs. | [A7] |
| CLI | `nitro-cli` installed; user in group `ne` | [A7] |
| Enclave CID | ≥ 4; random if omitted | [A6] |
| Hibernation | Cannot be enabled together with enclaves | [A2] |
| IAM role | `kms:Decrypt` on the bundle key (subject to the key policy), read on the bundle location. Its ARN is PCR3, pinned in the key policy (D-i). | 04 |
| Addon | The forwarder listens on vsock, so the parent also runs `@lodestar/native-nitro` | 05 |

Defaults (05): 2 vCPUs, 2048 MiB, CID 16. With 2 enclave vCPUs the parent needs ≥ 4 vCPUs on x86, ≥ 3 on Graviton.

### Forwarder

As 05, unchanged:

| Parent vsock port (CID 3) | Use |
| --- | --- |
| 5000 `CONFIG_PORT` | Signer reads `LaunchConfig` |
| 5001 `PROXY_PORT` | Signer sends `CONNECT <host> <port>\n` (TCP) or `UDP <host> <port>\n`; forwarder replies `OK\n` / `ERR <msg>\n`, then copies bytes or framed datagrams |
| 5002 `LOG_PORT` | Signer writes log lines; forwarder writes `STOP\n` to stop it |
| 9000 | Reserved: `nitro-cli` boot heartbeat |

| Enclave vsock port | Use |
| --- | --- |
| API port (default 9000) | Forwarder connects per inbound TCP connection |
| Metrics port (default 8008) | Same |

Launch, watch and stop: 05 "Forwarder launch". The forwarder must stay alive: it is the enclave's only network path.

- `nitro-cli run-enclave` returns at once; a separate process holds the enclave (`ProcessID`: "the process holding the enclave's resources" [A6]). The forwarder's death therefore does not end the enclave through the driver [A12].
- The signer ends it instead: when its `LOG_PORT` stream closes it exits (05 "Liveness"), and `init` reboots when the command exits [A11].
- `run-enclave` prints progress lines, then one JSON object with `EnclaveID` [A6]. `describe-enclaves` prints a JSON array with `State` `RUNNING` or `TERMINATING` [A23].

### Images

Built by the repository `Dockerfile`; commands and expected results: [`enclave/README.md`](../../enclave/README.md).

| Target | Content | Use |
| --- | --- | --- |
| `enclave` | Signer + native addon, `CMD remote-signer enclave --tee nitro` | `nitro-cli build-enclave --docker-uri` |
| `enclave-probe` | Same files, `CMD remote-signer enclave-probe --tee nitro` | Hardware probe |
| `parent` | The same tree and its Node binary, as files | The forwarder on the parent: `docker build --target parent --output type=local,dest=<dir>` |

- `nitro-cli build-enclave` takes the command from the image's `CMD` and uses `ENTRYPOINT` only when there is no `CMD` [A25].
- The addon is linked against glibc 2.28. Linked against the build image's glibc 2.36 it does not load on Amazon Linux 2023 (glibc 2.34): observed 2026-11-23.
- **Not reproducible yet**: base image by tag, unpinned build stage packages, stock `nitro-cli` kernel. PCRs of these images are for testing only (TODO 9, 38).

### Hardware probe

`remote-signer enclave-probe`: an enclave image that answers diagnostics instead of signing. It exists because a signer cannot start on Nitro until a networked store is built (key release and clock are), and because O1, O4, O5, O8 can only be answered on hardware.

| `GET` on the API port | Answers |
| --- | --- |
| `/` | Kernel, clock source, entropy source, `/dev/nsm` present, the enclave's wall clock |
| `/attest?nonce=<hex>&publicKey=<hex>` | The attestation document, base64, unverified |
| `/tcp?host=&port=[&tls=0]` | `dial` through the forwarder, then a TLS handshake that ends in the enclave; reports the verification result |
| `/udp?host=&port=` | One plain NTP exchange through the datagram relay; server time minus enclave time. Unauthenticated: a diagnostic, not a time source (08) |

- Plain HTTP, no tokens: it holds no secret. `start --probe` on the parent sends no bundle.
- Its `CMD` differs from the signer's, so its PCR2 differs: a key policy for the signer image never matches it.

### Packaging on the parent

Not decided (D-h). The forwarder is `remote-signer start --tee nitro`, a Node CLI.

| Option | Needs on the parent | Status |
| --- | --- | --- |
| systemd unit + host install | Node, the package, `nitro-cli`, allocator | What Lido tee-signer does (host binaries, `dnf install aws-nitro-enclaves-cli`) [A16] |
| Container | Allocator on the host; container gets `/dev/nitro_enclaves`, hugepages, `AF_VSOCK`, and `nitro-cli` inside. Container exit ends the enclave. | **Unverified** (O6) |

Either way the operator downloads the EIF and checks its PCRs against the published values (`nitro-cli describe-eif`).

## Network

The enclave has no network device. Every byte crosses the forwarder.

| Path | Route | TLS ends |
| --- | --- | --- |
| Validator client → signer | TCP on parent → vsock `<cid>:<api port>` | In the signer (bundle `api.tls`) |
| Signer → KMS, bundle source, store | vsock CID 3 `PROXY_PORT`, `CONNECT`, forwarder dials TCP | In the signer, explicit `ca` per destination |
| Signer → instance metadata | Never. The forwarder reads it on the parent; see [Credentials](#credentials) | — |
| Datagrams (NTS) | virtio-vsock has no datagrams; relay in the forwarder, to be built (D-g, TODO 39) | NTS authentication ends in the enclave (08) |

- Node cannot adopt an `AF_VSOCK` descriptor. The addon bridges each vsock connection to a unix socket pair; Node sees a `net.Socket` (branch `feat/nitro-native`).
- The signer never resolves names. The forwarder does; a wrong answer fails the TLS handshake.
- `listen`: 05 says "accept only from parent CID 3". The addon does not report the peer CID. AWS states the parent is the only possible peer [A2], so no check is made.
- No client address is available to the API server.
- Client construction over `dial`: network research §9.

## Attestation

| Item | Value | Source |
| --- | --- | --- |
| Device | `/dev/nsm`, ioctl with a CBOR request | addon, [A13] |
| Request | `Attestation {user_data?, nonce?, public_key?}` | [A13] |
| Field sizes | Each 0–1024 bytes | [A4] |
| Response | COSE_Sign1 (tag 18), algorithm ES384, payload = attestation document | [A4] |
| Document fields | `module_id`, `timestamp` (ms), `digest` = `"SHA384"`, `pcrs`, `certificate`, `cabundle`, optional `public_key`, `user_data`, `nonce` | [A4] |
| Signed by | AWS Nitro Attestation PKI. Root `CN=aws.nitro-enclaves, C=US, O=Amazon, OU=AWS`, 30 years, fingerprint `64:1A:03:21:A3:E2:44:EF:E4:56:46:31:95:D6:06:31:7E:D7:CD:CC:3C:17:56:E0:98:93:F3:C6:8F:79:BB:5B` | [A4] |
| Who verifies | KMS. The signer never verifies its own document. | [A8] |
| `Evidence.format` | `nitro-cose` | 05 |

Other NSM requests exist (`GetRandom`, `DescribePCR`, `ExtendPCR`, `LockPCR`, `LockPCRs`, `DescribeNSM`) [A13]. The addon implements `Attestation` only.

## Key release (`aws-kms-nitro`)

```mermaid
sequenceDiagram
  participant S as Signer (enclave)
  participant N as NSM
  participant F as Forwarder
  participant K as AWS KMS
  S->>S: generate RSA-2048 keypair
  S->>N: Attestation {public_key}
  N-->>S: signed document (PCRs + public key)
  S->>F: CONNECT kms.<region>.amazonaws.com 443
  S->>K: TLS: Decrypt {CiphertextBlob, KeyId, EncryptionAlgorithm RSAES_OAEP_SHA_256, Recipient {AttestationDocument, RSAES_OAEP_SHA_256}}
  K->>K: verify document, evaluate key policy on its PCRs, decrypt with the RSA private key
  K-->>S: CiphertextForRecipient (Plaintext absent)
  S->>S: CMS decrypt with private key → data key
  S->>S: decrypt bundle, zero key material
```

Built (`bundle/awsKms.ts`, `bundle/cms.ts`, `bundle/awsKmsOffline.ts`); header, request, response format, parser rules, tests and sources: 04 "`aws-kms`", "`aws-kms-nitro`" (sources K1–K28, fetched 2026-11-24).

- The KMS key is asymmetric (`RSA_4096`, `ENCRYPT_DECRYPT`). The bundle is made on an air-gapped machine from its public key; the signer is started with that one bundle (04 "One bundle").
- **Verified on hardware (O15, 2026-11-24):** KMS accepts `Recipient` on `Decrypt` with an asymmetric key and evaluates `kms:RecipientAttestation:*` for it. AWS's documents do not say so; observations in 04.

| Fact | Source |
| --- | --- |
| `Recipient` works with any AWS SDK; no Nitro-specific SDK needed | [A8b] [A8c] |
| `KeyEncryptionAlgorithm`: only `RSAES_OAEP_SHA_256` | [A8d] |
| With `Recipient`, "the `Plaintext` field in the response is null or empty". The signer refuses a non-empty one. | [A8c] |
| "AWS KMS relies on the digital signature for the attestation document… You cannot supply your own certificate" | [A8b] |
| No valid document → the measurement condition is not satisfied → denied | [A5], image research §1 |
| `CiphertextForRecipient`: CMS EnvelopedData version 2, one KeyTransRecipientInfo (version 2, `subjectKeyIdentifier`), RSAES-OAEP with SHA-256 and MGF1-SHA-256, AES-256-CBC content, BER with indefinite lengths. Not in AWS documents; from AWS's parser and the two KMS responses in its tests. Layout: 04. | [A14], 04 K9 |
| With an asymmetric key `KeyId` and `EncryptionAlgorithm` are required; both are sent, and the response's `KeyId` must match. No encryption context exists for asymmetric keys. | [A8c], 04 K15 |
| Limits: `CiphertextBlob` and `CiphertextForRecipient` 6144 bytes, `AttestationDocument` 262144 bytes, `public_key` inside the document 1024 bytes | [A8c] [A8d] [A4] |

Implementation notes:

- The request leaves through `platform.dial` to `kms.<region>.amazonaws.com:443`, TLS ended in the enclave against the root certificates built into Node.js (per-destination roots: TODO 18), signed with `LaunchConfig.credentials`.
- The parser accepts BER and DER forms of that one layout and nothing else. Lido tee-signer wrote one from the same reference and tested it against `openssl cms -encrypt`, not real KMS output [A16]. Ours is tested against AWS's two recorded responses (parse only), OpenSSL output (parse and decrypt) and a fake KMS (end to end).
- One bundle, so one `Decrypt`, at boot only (04). A new RSA-2048 key pair and attestation document for it.
- A structure the parser refuses is reported as an outline (offsets, tags, lengths, OIDs) in the error: enough to close O2 from a failed first run, no content.

| State | Item |
| --- | --- |
| Closed by this work | TODO 17 (release, CMS parsing); the KMS half of TODO 16; O9 as far as AWS documents go: size limits above |
| Still needs hardware | O9: accepted RSA sizes other than 2048 for the enclave's key, and any age limit on the document: not documented, not tested. |
| Still needs code | A networked store (TODO 11) before a signer on Nitro gets past boot step 3; until then a first run ends at the store, after `Opened the bundles`. |

### Key policy

```json
{
  "Sid": "Release to the attested enclave",
  "Effect": "Allow",
  "Principal": {"AWS": "<parent instance role>"},
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {
    "StringEqualsIgnoreCase": {
      "kms:RecipientAttestation:ImageSha384": "<PCR0>",
      "kms:RecipientAttestation:PCR1": "<PCR1>",
      "kms:RecipientAttestation:PCR2": "<PCR2>",
      "kms:RecipientAttestation:PCR3": "<PCR3>"
    }
  }
}
```

Whole policy, with the statement for exporting the public key and the debug-mode variant: [`enclave/README.md`](../../enclave/README.md) "Key release with AWS KMS".

| Rule | Reason |
| --- | --- |
| Pin PCR0, PCR1 and PCR2 | PCR0 alone has no boundary between sections (image research §1) |
| Pin PCR3 (D-i) | Binds release to the parent's IAM role: `SHA384(0x00 * 48 ‖ role ARN)`, known at deploy. A new or renamed role needs a policy change, or with a locked policy a new key. |
| Do not pin PCR4 | The instance ID changes when an instance is replaced. Lido tee-signer pins PCR3 and omits PCR4 for the same reason [A16]. |
| Never PCR8 alone | It authorises every image the signing key ever signs |
| No other principal has `kms:Decrypt` | 04 |
| The public key is not protected | Anyone who has it can make a bundle KMS releases to the enclave, the parent included. Covered by the signer loading one bundle only (04 "One bundle"), not by the policy. |
| Upgrade | List old and new values for each key (values are OR, keys are AND); remove the old after every signer has restarted |
| Whoever can `kms:PutKeyPolicy` or `kms:CreateGrant` can release the key without the condition | Part of the trust base, unless the policy is locked (below) |
| Debug mode | PCRs are all zero [A3]. A policy that pins the real values denies it. AWS's tutorial pins 96 zeros to test in debug mode (04 K9): that releases to any image in debug mode. Throwaway key and test bundle only. |

### Locking the policy

| Fact | Source |
| --- | --- |
| "an AWS KMS key policy does not automatically give permission to the account or any of its identities" | [A17] |
| The default statement (`kms:*` to the account root) lets IAM policies grant access. Without it, "IAM policies that allow access to the key are ineffective". | [A17] |
| Key administrators "can give themselves and others AWS KMS permissions not specified in this policy" | [A17] |
| KMS rejects a policy that locks out the caller unless `BypassPolicyLockoutSafetyCheck` is set. With no principal able to manage it, "the key becomes unmanageable and you must contact AWS Support to regain access". | [A17] |

- Locked policy: no account-root statement, and no principal with `kms:PutKeyPolicy`, `kms:CreateGrant` or key deletion. Then the operator's own administrators cannot change who gets the key. AWS Support remains in the trust base.
- Cost: the measurements can never be updated. Every release needs a new KMS key and new bundles.
- Lido tee-signer reads its key policy at start and refuses mainnet with a changeable one [A16].
- Without a lock, Nitro gives the same guarantee as GCP ([05b](./05b-tee-gcp.md)): the TEE does not protect against the operator's cloud administrators.
- D-m is open, leaning locked (2026-11-22). The cost above is the concern. `feat/aws-infrastructure` (unmerged) seals the key policy and moves the measurement to a publisher-owned key tag compared in a protected IAM policy, so a release changes a tag, not the key. It compares `ImageSha384` only and was checked with mocked plans, not against AWS.

## Credentials

KMS and the bundle source need SigV4 credentials. The instance metadata service is reachable only from the parent.

Decided (D-a): the forwarder passes them in `LaunchConfig`.

| Step | Where | Detail |
| --- | --- | --- |
| 1 | Forwarder (parent) | Reads the instance-role credentials from the metadata service before launch: IMDSv2 token from `PUT /latest/api/token`, role name from `GET /latest/meta-data/iam/security-credentials/`, then `…/security-credentials/<role>` → `{Code, AccessKeyId, SecretAccessKey, Token, Expiration}` [A24] |
| 2 | Forwarder → signer | `LaunchConfig.credentials` (06) over `CONFIG_PORT` |
| 3 | Signer | Passes them as explicit `credentials` to the KMS and bundle-source clients. No credential provider chain. |

- Precedent: AWS `kmstool`; Lido tee-signer's host agent (`-creds imds`) [A16].
- Stock AWS credential providers bypass `dial` and are forbidden (network research §2).
- Safe although untrusted: these credentials are "not secret from the operator; useless without the attestation" (04).
- No refresh: KMS and the bundle source are used only at boot. The metadata service publishes new credentials "at least five minutes before the expiration of the old credentials" [A24], so what the forwarder reads is valid for at least that long. Boot that outlasts them fails; the supervisor restarts the forwarder.
- `--nitro.credentials none` launches without them, for an enclave that needs no AWS API. `--probe` never reads them: the probe must start on an instance without a role.
- Built: the read, the launch config field and its validation, the hand-over to key release and secret source, and the KMS client that signs with them (04). No secret source consumes them yet (TODO 16). The role-name listing is not checked on an instance (O12).
- The KMS client is given every setting in code: it reads no AWS environment variable that could redirect it and opens no AWS configuration file (both tested, 04).
- The enclave has no route to the metadata service and the signer never asks the forwarder for it.
- Store credentials never come from here: bundle only (D4). Static keys for now (D-c).

## Clock and entropy

| Topic | State |
| --- | --- |
| Clock | Decided (D-g): `QuorumClock` on NTS sources, NTS-KE over `dial`, NTP through a datagram relay in the forwarder. Not built (TODO 39). Parent influence on the enclave clock and counter is **unverified** (08 O1). A wrong clock makes SigV4 requests fail; the SDK corrects its offset from response `Date` headers (network research §2). |
| Entropy | The AWS x86_64 command line sets `random.trust_cpu=on` [A9]. 05 says "seed from NSM `GetRandom` at start"; the addon has no `GetRandom` yet (TODO 32). Whether the AWS kernel feeds NSM entropy to the pool by itself is **unverified** (O5). The mainline NSM driver registers a hardware random source, `nsm-hwrng` [A19]; whether it seeds the pool before first use on the own kernel is part of O5. |

## Kernel

Decided (D-d): build our own, new enough for Node 26. The AWS blob is not used.

| Fact | Source |
| --- | --- |
| `nitro-cli` v1.5.3 blobs: Linux 4.14.256 (x86_64 and aarch64) | [A9] |
| Node 24 and Node 26, Tier 1 on Linux x64 / arm64: "kernel >= 4.18, glibc >= 2.28". Footnote: "Older kernel versions may work. However, official Node.js release binaries are built on RHEL 8 systems with kernel 4.18." | [A15] [A18] |
| Node 26 on musl (x64, Tier 2): "kernel >= 6.12, musl >= 1.2.5" | [A18] |
| Node `main` (27), Tier 1: "kernel >= 5.14, glibc >= 2.34" | [A18] |
| The NSM driver is in mainline from Linux 6.8: `drivers/misc/nsm.c`, `CONFIG_NSM` (tristate, "depends on VIRTIO", "select HW_RANDOM"). Absent in 6.7. | [A19] |
| AWS's bootstrap repository builds Linux 6.6.79 with Nix from `microvm-kernel-config-{x86_64,aarch64}`, with two patches: `nsm.patch` and "vsock/virtio: Remove queued_replies pushback logic" | [A20] |
| That vsock patch fixes a deadlock specific to enclaves: parent and enclave are two virtio-vsock drivers facing each other; when both transmit queues fill, both stop receiving. | [A20] |
| The pushback logic (`queued_replies`) is still in mainline `net/vmw_vsock/virtio_transport.c` at v6.12, v6.18 and v7.3 | [A21] |
| Longterm kernels and projected end of life: 6.6 December 2027; 6.12 and 6.18 December 2028 | [A22] |

Proposed build, to confirm in the image-build spec (TODO 27, 38):

| Choice | Value | Reason |
| --- | --- | --- |
| Version | 6.12 longterm, latest point release, source tarball pinned by hash (D-o) | Meets every Node 26 row above and Node 27's; NSM driver needs no patch; supported to December 2028 |
| Config | Start from AWS's microvm configs [A20]; `CONFIG_NSM=y` (built in), no `nsm.ko` in the ramdisk | Smallest change from a configuration AWS boots; AWS `init` skips a missing `nsm.ko` [A11]; nothing to load at run time |
| Patches | AWS's vsock pushback patch, rebased | Not upstream [A21]; without it the deadlock above is possible |
| Build | Reproducible, x86_64 and aarch64, in release CI (TODO 38) | The kernel is in PCR0 and PCR1 |

- A kernel change alters PCR0 and PCR1 only.
- The image keeps Node 24 (repository `engines`); Node 26 needs no kernel change.
- Nothing here has booted: O1, O10, O11.

## Operator flow

| Step | Who | Action |
| --- | --- | --- |
| 1 | Release CI | Build OCI image → EIF. Publish EIF, PCR0–2 per architecture. |
| 2 | Operator, connected machine | Terraform provisions the `RSA_4096` key and attestation policy on `feat/aws-terraform`; `aws kms get-public-key` exports its public key for offline wrapping (`enclave/README.md`). |
| 3 | Operator, air-gapped machine | Generate the validator keys; `remote-signer bundle create --keyRelease.publicKey <file> …` → one bundle (04). Carry it back and upload it. |
| 4 | Operator | Launch a parent instance with enclave support, the IAM role, and the allocator sized for the enclave. |
| 5 | Parent | Download the EIF; `nitro-cli describe-eif` PCRs equal the published ones. |
| 6 | Parent | `remote-signer start --tee nitro --nitro.eif … --bundle …` under a supervisor. |
| 7 | Operator | `nitro-cli describe-enclaves`: measurements equal the published ones; `/upcheck` through the forwarder. |

Restart: the supervisor restarts the forwarder, which launches a new enclave; it repeats key release. No state survives in the enclave.

## Failure behaviour

| Event | Result |
| --- | --- |
| Wrong or modified EIF | PCRs differ → KMS denies → signer exits 1 |
| Debug mode | PCRs zero → KMS denies, as long as the policy pins the real measurements |
| KMS answers with `Plaintext` | Signer refuses it and exits 1: the policy does not require attestation |
| KMS answers with a structure the parser refuses | Exit 1; the error carries the structure's outline (O2) |
| Forwarder dies | The signer sees `LOG_PORT` close and exits; `init` reboots; the enclave ends |
| Enclave exits | Forwarder sees it in `describe-enclaves`, exits 1 (05) |
| Forwarder tampers with traffic | TLS failure; denial of service only |
| Forwarder sends a different `LaunchConfig` | Different bundle URIs or ports. A bundle only decrypts with a key the caller's policy releases (04). |
| Parent stopped | Enclave terminated [A2] |
| KMS unreachable at boot | Boot fails; exit 1 |

## Prior art: Lido tee-signer on Nitro

`lidofinance/tee-signer` @ `5f968db` (pre-release) [A16].

| Topic | tee-signer | Here |
| --- | --- | --- |
| Image | `FROM scratch`, one static Go binary, fixed flags in `ENTRYPOINT` | Node runtime + JS + addon; larger PCR2 surface |
| EIF builder | `nitro-cli build-enclave` in a pinned container, built twice; PCRs recomputed by an own script | `eif_build` with hash-checked inputs |
| Kernel | AWS blob | Own build (D-d) |
| Outbound | AWS `vsock-proxy`, one fixed vsock port per destination, allowlist | One `PROXY_PORT` with `CONNECT` (05) |
| Inbound | Own TCP → vsock forwarder | Same |
| Per-deployment config | Host agent sends it at every start; its hash is in every KMS encryption context | `LaunchConfig`; secrets and security settings only in bundles |
| Credentials | Host agent reads IMDS, hands them over vsock | Same, in `LaunchConfig` (D-a) |
| Key policy | PCR0, PCR1, PCR2, PCR3 | Same (D-i) |
| Clock | NTS over an own UDP relay | Same, to be built (D-g) |
| Host packaging | systemd + shell script + host binaries | D-h |

## Differences from 04 and 05

Pending edits; listed in [TODO](./TODO.md).

| Spec text | This document |
| --- | --- |
| 05 Image: "`nitro-cli build-enclave` → EIF" | `eif_build` |
| 05 Image: "PCR0 published per release" | PCR0, PCR1, PCR2 |
| 05 Q7: addon or `socat` | Addon, built |
| 05 `listen`: "accept only from parent CID 3" | No check; the platform guarantees it |

## Open items

| # | Item | How to close |
| --- | --- | --- |
| O1 | Node 24 on the own kernel inside an enclave | Boot the image on hardware. On the stock kernel it runs (O14). |
| O2 | Real KMS `CiphertextForRecipient` bytes match the CMS shape of [A14] | **Closed 2026-11-24.** They do: form 1 of 04, 493 bytes. The parser opens it; the answer is kept as a test vector. |
| O3 | PCRs predicted by `eif_build` equal the attested ones | Hardware (image research O11) |
| O4 | vsock and `/dev/nsm` through the addon inside an enclave | **Closed 2026-11-24.** Both work: the probe served over vsock and returned a 4465-byte attestation document in 8 ms. |
| O5 | Entropy at first use inside the enclave; NSM `GetRandom` in the addon | Read the own kernel's config and the NSM driver's `nsm-hwrng` path [A19]; add `GetRandom` |
| O6 | Forwarder and `nitro-cli` in a container: device, hugepages, `AF_VSOCK` | Test on a parent instance |
| O7 | Minimum enclave memory for our image (ramdisk + Node heap) | Measure once the image exists |
| O8 | Parent influence on the enclave clock | 08 O1 |
| O9 | KMS limits on the attestation document's age and on the RSA key size | Age and accepted RSA sizes: not found in AWS documents (searched again 2026-11-24). Documented: `public_key` ≤ 1024 bytes [A4], document ≤ 262144 bytes [A8d]. AWS's client uses RSA-2048 [A14], as does the signer. Test other sizes on hardware only if needed. |
| O10 | An own 6.12 kernel boots under the Nitro hypervisor with AWS's microvm config carried forward | Hardware |
| O11 | AWS's vsock patch applies to 6.12; the kernel build is reproducible | Build twice in CI (TODO 38) |
| O15 | KMS `Decrypt` with `Recipient` on an asymmetric (`RSA_4096`) KMS key, and `kms:RecipientAttestation:*` conditions evaluated for it | **Closed 2026-11-24.** Both hold (04). PCR3 is SHA-384 of 48 zero bytes and the role's ARN including its path; it follows the instance profile at the next enclave launch. CloudTrail records the measurements KMS saw, base64, on successful `Decrypt` events only: a denied event has none. |
| O12 | `GET …/iam/security-credentials/` returns the role name on its first line | **Closed 2026-11-24.** The forwarder read the role and its credentials (IMDSv2 required, hop limit 1). |
| O13 | Datagram relay, `STOP`, and the signer ending the enclave when its forwarder dies, on hardware | **Closed 2026-11-24.** Probe rows 4, 6, 7: SIGINT ends the forwarder with exit 0 in about 0.5 s and no enclave is left; after `kill -9` the enclave is gone within 2 s. |
| O14 | Node 24 on the stock `nitro-cli` kernel | **Closed 2026-11-24.** Node v24.22.3 runs on the stock kernel `4.14.256-209.484.amzn2.aarch64` (nitro-cli 1.5.3). Clock source `arch_sys_counter`, the only one offered; `nsm-hwrng`, `crng init done` at 0.61 s. |

## Sources

Fetched 2026-11-18.

| # | Source |
| --- | --- |
| A1 | AWS, Nitro Enclaves concepts — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html |
| A2 | AWS, What is Nitro Enclaves (requirements, considerations) — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html |
| A3 | AWS, Cryptographic attestation (PCR table, PCR3 / PCR4 examples, debug mode) — https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html |
| A4 | AWS, Verifying the root of trust — https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html |
| A5 | AWS, Using cryptographic attestation with AWS KMS — https://docs.aws.amazon.com/enclaves/latest/user/kms.html |
| A6 | AWS, `nitro-cli run-enclave` — https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-run-enclave.html |
| A7 | AWS, Install the Nitro Enclaves CLI on Linux — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-cli-install.html |
| A8 | AWS KMS, Cryptographic attestation support — https://docs.aws.amazon.com/kms/latest/developerguide/cryptographic-attestation.html |
| A8b | AWS KMS, How to make attested calls — https://docs.aws.amazon.com/kms/latest/developerguide/attested-calls.html |
| A8c | AWS KMS API, `Decrypt` — https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html |
| A8d | AWS KMS API, `RecipientInfo` — https://docs.aws.amazon.com/kms/latest/APIReference/API_RecipientInfo.html |
| A9 | aws/aws-nitro-enclaves-cli v1.5.3: `blobs/x86_64/{bzImage.config,cmdline}`, `blobs/aarch64/Image.config` |
| A10 | aws/aws-nitro-enclaves-image-format v0.8.1 `src/defs/eif_hasher.rs` (`tpm_extend_finalize_reset`) |
| A11 | aws/aws-nitro-enclaves-sdk-bootstrap @ `f718dea60a9d` `init/init.c` |
| A12 | Linux v6.12 `drivers/virt/nitro_enclaves/ne_misc_dev.c` (`ne_enclave_release`), `Documentation/virt/ne_overview.rst` |
| A13 | aws/aws-nitro-enclaves-nsm-api @ `5378eca` `src/api/mod.rs` |
| A14 | aws/aws-nitro-enclaves-sdk-c @ `f2dbc3fb1ab9` `source/cms.c` |
| A15 | nodejs/node `v24.x` `BUILDING.md`, platform list |
| A18 | nodejs/node `v26.x` and `main` `BUILDING.md`, platform list. Fetched 2026-11-22. |
| A19 | Linux `drivers/misc/nsm.c` and `drivers/misc/Kconfig` at v6.12; `nsm.c` present at v6.8, absent at v6.7. Fetched 2026-11-22. |
| A20 | aws/aws-nitro-enclaves-sdk-bootstrap @ `f718dea60a9d` `kernel/{kernel.nix,nsm.patch,0001-vsock-virtio-Remove-queued_replies-pushback-logic.patch,microvm-kernel-config-*}` |
| A21 | Linux `net/vmw_vsock/virtio_transport.c` at v6.6, v6.12, v6.18, v7.3. Fetched 2026-11-22. |
| A24 | AWS EC2, Retrieve security credentials from instance metadata — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-metadata-security-credentials.html; instance metadata categories (`iam/security-credentials/role-name`) — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-metadata.html. Fetched 2026-11-22. |
| A23 | AWS, `nitro-cli describe-enclaves`, `nitro-cli terminate-enclave` — https://docs.aws.amazon.com/enclaves/latest/user/cmd-nitro-describe-enclaves.html. Fetched 2026-11-22. |
| A25 | aws/aws-nitro-enclaves-cli @ `536dca352e13`: `enclave_build/src/docker.rs` (`extract_image`: `CMD` if set, else `ENTRYPOINT`); aws/aws-nitro-enclaves-sdk-bootstrap @ `f718dea`: `init/init.c` (runs `/cmd` with `/env`, `reboot` when it exits). Fetched 2026-11-23. |
| A22 | kernel.org, Longterm release kernels — https://www.kernel.org/category/releases.html. Fetched 2026-11-22. |
| A17 | AWS KMS, Default key policy — https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html |
| A16 | lidofinance/tee-signer @ `5f968db`: `platform-aws/deploy/{README.md,parent-run.sh,signer-runner.service,enclave/Dockerfile,kms-key-policy.json.tmpl}`, `platform-aws/nitro/cms.go`, `scripts/{nitro-eif.sh,kms-policy.sh}` |

Research documents: [network I/O through `TeePlatform`](../research/network-io-through-tee.md), [image measurement](../research/image-measurement.md).
