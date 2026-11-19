# 05a — TEE on AWS (Nitro Enclaves)

How the `nitro` platform of [05](./05-tee.md) works on AWS, end to end. Checked 2026-11-18.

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
    BOOT["Kernel, init, nsm.ko"]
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
| Kernel, `init`, `nsm.ko`, root filesystem (Node, signer, addon, CA roots) | Yes | Measured into PCR0–2 |
| Parent OS, root on the parent, forwarder, `nitro-cli`, `LaunchConfig`, network, DNS | No | Can deny service, delay, drop, replay. Cannot read or forge: TLS ends in the signer. |
| Bundle storage | No | Authenticated ciphertext (04) |
| Slashing store | Yes, for safety | Authenticated by TLS and bundle credentials (03) |

Not measured: the parent, the forwarder, launch flags, vsock traffic, CPU count, memory size (image research §1).

## Image (EIF)

One file. The parent's kernel is not shared, so the image carries its own.

| Part | Content | Origin | PCR |
| --- | --- | --- | --- |
| Kernel | `bzImage` (x86_64) / `Image` (aarch64) | AWS blob [A9] (D-d) | 0, 1 |
| Command line | x86_64: `reboot=k panic=30 pci=off nomodules console=ttyS0 i8042.noaux i8042.nomux i8042.nopnp i8042.dumbkbd random.trust_cpu=on` | AWS blob [A9] | 0, 1 |
| Ramdisk 0 | `init`, `nsm.ko` | AWS blobs [A9] | 0, 1 |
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

- `--debug-mode` or `--attach-console` → all PCRs zero [A3]. Key release then fails. Never used with real bundles.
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
  I->>I: load nsm.ko, read /env and /cmd, pivot into /rootfs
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
| NSM driver | `init` loads `nsm.ko`; `/dev/nsm` appears | [A11] |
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
| IAM role | `kms:Decrypt` on the bundle key (subject to the key policy), read on the bundle location | 04 |
| Addon | The forwarder listens on vsock, so the parent also runs `@lodestar/native-nitro` | 05 |

Defaults (05): 2 vCPUs, 2048 MiB, CID 16. With 2 enclave vCPUs the parent needs ≥ 4 vCPUs on x86, ≥ 3 on Graviton.

### Forwarder

As 05, unchanged:

| Parent vsock port (CID 3) | Use |
| --- | --- |
| 5000 `CONFIG_PORT` | Signer reads `LaunchConfig` |
| 5001 `PROXY_PORT` | Signer sends `CONNECT <host> <port>\n`; forwarder dials TCP, replies `OK\n` / `ERR <msg>\n`, then copies bytes |
| 5002 `LOG_PORT` | Signer writes log lines |
| 9000 | Reserved: `nitro-cli` boot heartbeat |

| Enclave vsock port | Use |
| --- | --- |
| API port (default 9000) | Forwarder connects per inbound TCP connection |
| Metrics port (default 8008) | Same |

Launch, watch and stop: 05 "Forwarder launch". The forwarder must stay alive: it is the enclave's only network path, and if the process holding the enclave exits the enclave ends [A12].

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
| Signer → instance metadata | Not reachable from the enclave; see [Credentials](#credentials) | Plain HTTP |
| Datagrams (NTS) | virtio-vsock has no datagrams; needs a relay in the forwarder | 08, D-g |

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
  S->>K: TLS: Decrypt {CiphertextBlob, KeyId, Recipient {AttestationDocument, RSAES_OAEP_SHA_256}}
  K->>K: verify document, evaluate key policy on its PCRs
  K-->>S: CiphertextForRecipient (Plaintext absent)
  S->>S: CMS decrypt with private key → data key
  S->>S: decrypt bundle, zero key material
```

| Fact | Source |
| --- | --- |
| `Recipient` works with any AWS SDK; no Nitro-specific SDK needed | [A8b] [A8c] |
| `KeyEncryptionAlgorithm`: only `RSAES_OAEP_SHA_256` | [A8d] |
| With `Recipient`, "the `Plaintext` field in the response is null or empty" | [A8c] |
| "AWS KMS relies on the digital signature for the attestation document… You cannot supply your own certificate" | [A8b] |
| No valid document → the measurement condition is not satisfied → denied | [A5], image research §1 |
| `CiphertextForRecipient` format: AWS documents do not state it. AWS's C SDK parses CMS EnvelopedData version 2, one KeyTransRecipientInfo, RSA-OAEP-SHA256 key transport, AES-256-CBC content, BER (indefinite lengths allowed). | [A14] |
| `KeyId` is optional for symmetric keys but recommended; always sent | [A8c] |

Implementation notes:

- The CMS parser is ours to write (TODO 17). It must accept BER, not only DER [A14]. Lido tee-signer wrote one from the same reference and tested it against `openssl cms -encrypt`, not real KMS output [A16].
- The response size limit is 6144 bytes for `CiphertextForRecipient` [A8c]; a 32-byte data key fits.
- One `Decrypt` per bundle, at boot only (04).

### Key policy

```json
{
  "Effect": "Allow",
  "Principal": {"AWS": "<parent instance role>"},
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {
    "StringEqualsIgnoreCase": {
      "kms:RecipientAttestation:ImageSha384": "<PCR0>",
      "kms:RecipientAttestation:PCR1": "<PCR1>",
      "kms:RecipientAttestation:PCR2": "<PCR2>"
    }
  }
}
```

| Rule | Reason |
| --- | --- |
| Pin PCR0, PCR1 and PCR2 | PCR0 alone has no boundary between sections (image research §1) |
| Optional `PCR3` | Binds release to the parent's IAM role. Lido tee-signer pins it and omits PCR4 so an instance can be replaced [A16]. (D-i) |
| Never PCR8 alone | It authorises every image the signing key ever signs |
| No other principal has `kms:Decrypt` | 04 |
| Upgrade | List old and new values for each key (values are OR, keys are AND); remove the old after every signer has restarted |
| Whoever can `kms:PutKeyPolicy` or `kms:CreateGrant` can release the key without the condition | Part of the trust base, unless the policy is locked (below) |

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
- Without a lock, Nitro gives the same guarantee as GCP ([05b](./05b-tee-gcp.md)): the TEE does not protect against the operator's cloud administrators. Decision D-m.

## Credentials

KMS and the bundle source need SigV4 credentials. The instance metadata service is reachable only from the parent.

| Option | In-enclave code | Precedent |
| --- | --- | --- |
| A. Forwarder reads the instance-role credentials and puts them in `LaunchConfig` | None | AWS `kmstool`; Lido tee-signer's host agent (`-creds imds`) [A16] |
| B. Own IMDSv2 client in the signer, through the forwarder | Small HTTP client | — |

- Stock AWS credential providers bypass `dial` and are forbidden (network research §2).
- Either option is safe: these credentials are "not secret from the operator; useless without the attestation" (04).
- Recommended: A. KMS and the bundle source are used only at boot, so no refresh is needed. Decision D-a.
- Store credentials never come from here: bundle only (D4).

## Clock and entropy

| Topic | State |
| --- | --- |
| Clock | Parent influence on the enclave clock is **unverified** (08 O1). The signing time bound uses store time (03, 08), not the enclave clock. A wrong clock makes SigV4 requests fail; the SDK corrects its offset from response `Date` headers (network research §2). |
| Entropy | The AWS x86_64 command line sets `random.trust_cpu=on` [A9]. 05 says "seed from NSM `GetRandom` at start"; the addon has no `GetRandom` yet (TODO 32). Whether the AWS kernel feeds NSM entropy to the pool by itself is **unverified** (O5). |

## Kernel

| Fact | Source |
| --- | --- |
| `nitro-cli` v1.5.3 blobs: Linux 4.14.256 (x86_64 and aarch64) | [A9] |
| Node 24 Tier 1 on Linux x64 / arm64: "kernel >= 4.18, glibc >= 2.28". Footnote: "Older kernel versions may work. However, official Node.js release binaries are built on RHEL 8 systems with kernel 4.18." | [A15] |
| AWS's bootstrap repository builds a newer kernel (6.6.79) with the NSM driver | network research §8 |

Node 24 on the AWS 4.14 blob is outside Node's supported range and **unverified** (O1). This strengthens the case for a newer kernel in D-d. A kernel change alters PCR0 and PCR1 only.

## Operator flow

| Step | Who | Action |
| --- | --- | --- |
| 1 | Release CI | Build OCI image → EIF. Publish EIF, PCR0–2 per architecture. |
| 2 | Operator | Create a KMS key with the policy above. |
| 3 | Operator machine | `remote-signer bundle create` → upload bundles (04). |
| 4 | Operator | Launch a parent instance with enclave support, the IAM role, and the allocator sized for the enclave. |
| 5 | Parent | Download the EIF; `nitro-cli describe-eif` PCRs equal the published ones. |
| 6 | Parent | `remote-signer start --tee nitro --nitro.eif … --bundle …` under a supervisor. |
| 7 | Operator | `nitro-cli describe-enclaves`: measurements equal the published ones; `/upcheck` through the forwarder. |

Restart: the supervisor restarts the forwarder, which launches a new enclave; it repeats key release. No state survives in the enclave.

## Failure behaviour

| Event | Result |
| --- | --- |
| Wrong or modified EIF | PCRs differ → KMS denies → signer exits 1 |
| Debug mode | PCRs zero → KMS denies |
| Forwarder dies | Enclave ends [A12] |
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
| EIF builder | `nitro-cli build-enclave` in a pinned container, built twice; PCRs recomputed by an own script | `eif_build` with hash-checked blobs |
| Kernel | AWS blob | D-d |
| Outbound | AWS `vsock-proxy`, one fixed vsock port per destination, allowlist | One `PROXY_PORT` with `CONNECT` (05) |
| Inbound | Own TCP → vsock forwarder | Same |
| Per-deployment config | Host agent sends it at every start; its hash is in every KMS encryption context | `LaunchConfig`; secrets and security settings only in bundles |
| Credentials | Host agent reads IMDS, hands them over vsock | D-a |
| Key policy | PCR0, PCR1, PCR2, PCR3 | PCR0–2; PCR3 is D-i |
| Clock | NTS over an own UDP relay | 08, D-g |
| Host packaging | systemd + shell script + host binaries | D-h |

## Differences from 04 and 05

Pending edits; listed in [TODO](./TODO.md).

| Spec text | This document |
| --- | --- |
| 05 Image: "`nitro-cli build-enclave` → EIF" | `eif_build` |
| 05 Image: "PCR0 published per release"; 04 policy pins `ImageSha384` only | PCR0, PCR1, PCR2 |
| 05 Q7: addon or `socat` | Addon, built |
| 05 `listen`: "accept only from parent CID 3" | No check; the platform guarantees it |
| 05 Parent requirements: "Forwarder allowlist includes the instance metadata service" | Only under credentials option B |
| 04: credentials "from the instance metadata service through `platform.dial`" | Option A or B (D-a) |

## Open items

| # | Item | How to close |
| --- | --- | --- |
| O1 | Node 24 on Linux 4.14.256 | Boot the image on hardware, or decide D-d for a newer kernel |
| O2 | Real KMS `CiphertextForRecipient` bytes match the CMS shape of [A14] | First run on hardware; keep the bytes as a test vector |
| O3 | PCRs predicted by `eif_build` equal the attested ones | Hardware (image research O11) |
| O4 | vsock and `/dev/nsm` through the addon inside an enclave | Hardware (TODO 21) |
| O5 | Entropy at first use inside the enclave; NSM `GetRandom` in the addon | Read the AWS kernel config and NSM driver; add `GetRandom` |
| O6 | Forwarder and `nitro-cli` in a container: device, hugepages, `AF_VSOCK` | Test on a parent instance |
| O7 | Minimum enclave memory for our image (ramdisk + Node heap) | Measure once the image exists |
| O8 | Parent influence on the enclave clock | 08 O1 |
| O9 | KMS limits on the attestation document's age and on the RSA key size | Not found in AWS documents; test on hardware |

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
| A17 | AWS KMS, Default key policy — https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html |
| A16 | lidofinance/tee-signer @ `5f968db`: `platform-aws/deploy/{README.md,parent-run.sh,signer-runner.service,enclave/Dockerfile,kms-key-policy.json.tmpl}`, `platform-aws/nitro/cms.go`, `scripts/{nitro-eif.sh,kms-policy.sh}` |

Research documents: [network I/O through `TeePlatform`](../research/network-io-through-tee.md), [image measurement](../research/image-measurement.md).
