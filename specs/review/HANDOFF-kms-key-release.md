# Handoff: KMS key release (`feat/kms-key-release`, PR #16)

From the session that built this branch and ran it on hardware (2026-11-24), to the secrets design work. Read with [`remote-signer-config-audit.md`](remote-signer-config-audit.md): that file lists every setting; this one says where the design came from, what was proven, and what is known to be weak.

**State:** proof of concept. It works end to end on real hardware, and it was built fast around decisions made in one evening. Treat every row of "Design decisions" as open.

How to read the sources in this file:

| Mark | Meaning |
| --- | --- |
| **HW** | Observed on hardware on 2026-11-24 by a test agent; I checked its evidence files that day |
| **Doc** | From AWS documentation, collected by a subagent into `specs/remote-signer/04-secrets.md` (sources K1–K28). I did not re-read each one |
| **Code** | Read in this branch |

## What the branch does

| Step | Where | What |
| --- | --- | --- |
| Create | `bundle create --keyRelease.publicKey <file>` | Offline. Random 32-byte data key encrypts the payload (AES-256-GCM); the data key is encrypted with RSA-OAEP SHA-256 to the public key of an `RSA_4096` KMS key. The file is the JSON `aws kms get-public-key` prints; its `KeyId` becomes the header's `keyArn` |
| Open, Nitro | `src/bundle/awsKms.ts`, `AwsKmsNitroKeyRelease` | Fresh RSA-2048 key pair, attestation document over its public key, KMS `Decrypt` with `Recipient`, answer parsed by `src/bundle/cms.ts` |
| Open, trusted host | `AwsKmsKeyRelease` | Plain `Decrypt`, credentials from `AWS_*` variables read by our code |
| Guard | `src/bundle/index.ts`, `assertMakerKnown` | One bundle per start when the release cannot say who made the bundle |

## Who wrote what

| Commits | From |
| --- | --- |
| `050e0a0` … `15b4b58`, `e37a65c` | This session and its subagents |
| `6fb4139` (KMS provisioning moved to Terraform; removed `aws-kms policy-json`) | Another session, 2026-11-25. Not reviewed by me |
| `cd7b483`, `1882b1a` (audit worksheet) | Another session, 2026-12-09 |

## Decisions the user made (2026-11-24)

These were instructions, in the user's words where quoted. They may be revisited; they were not derived from analysis.

| # | Decision | Quote or note |
| --- | --- | --- |
| U1 | Bundles are made on an air-gapped machine from a public key fetched from KMS | "a public key needs to be gotten from kms and then transferred via hardware to an airgapped machine where the validator keys will be generated and then encrypted with the public key" |
| U2 | One bundle per signer | "i think there will only ever need to be one bundle. no need to complicate things". This replaced a design where several bundles shared one data key |
| U3 | No authenticity check of the public key file | "no fingerprint match, just encrypt/decrypt is fine". A SHA-256 fingerprint flag existed and was removed |
| U4 | Nitro signs KMS requests with the parent's instance role credentials | "for simplicity we will go with instance credentials". A separate application role was discussed and dropped |
| U5 | Trusted host takes KMS credentials from `AWS_*` variables | "this is fine" |
| U6 | Fewer operator steps | "think simple for simple operators. make it EASY with less steps" |

## Design decisions made along the way

Made by this session or its subagents without a design review. Consequences are mine.

| # | Decision | Consequence | Worksheet rows |
| --- | --- | --- | --- |
| D1 | Only `RSA_4096` with `RSAES_OAEP_SHA_256` | Other sizes and algorithms refused at create and at open (512-byte check) | F1, J4 |
| D2 | Key policy pins PCR0, PCR1, PCR2 and PCR3 (parent role) | A new image or a new instance role needs a policy change. Whether PCR1 and PCR2 add anything once PCR0 is pinned was not checked | — |
| D3 | Key policy has no account-root statement | IAM policies cannot grant use of the key. If the administrator principal is deleted, nobody can manage the key | — |
| D4 | The administrator may change the policy, but not disable, tag or alias the key | They can give themselves `kms:Decrypt` and read the bundle. In an incident they must change the policy or schedule deletion (**HW**: `DisableKey`, `TagResource`, `CreateAlias` were denied) | — |
| D5 | Header names the key ARN in clear; the signer calls only `kms.<region>.amazonaws.com` | No alias, no FIPS endpoint, `aws` partition only | F2 |
| D6 | Own strict parser for KMS's answer (`cms.ts`, 454 lines) | The format is undocumented; taken from AWS's C SDK and its two recorded answers. Alternative: a CMS library | — |
| D7 | AWS SDK client with every configuration lookup pinned off | Large dependency inside the measured image. Alternative: hand-written request signing. A test watches file reads to prove nothing in `~/.aws` is opened | G11, H3 |
| D8 | Signer refuses a plaintext answer to an attested request | Catches a policy that is not attestation-gated | — |
| D9 | KMS is called once, at boot; credentials are read once | Every restart needs KMS reachable. No refresh, expiry not enforced | F3 |
| D10 | `--tee none` can open KMS bundles | No enclave guarantee; exists for symmetry and for testing | E2–E4, G12 |
| D11 | One-bundle rule applies on a trusted host and to a mix with `passphrase` | It blocks a config bundle next to a keys bundle everywhere, though the threat is Nitro's parent only | G2, G13 |
| D12 | No bundle version, expiry or revocation | The parent can start the enclave with any older bundle made for the same key | — |
| D13 | No encryption context | Not possible with an asymmetric key (**Doc** K15). Nothing binds a bundle to a purpose or signer beyond the key | — |
| D14 | `start` never launches a debug enclave | No debug-mode key release, even for testing | — |

## Known weaknesses, in my order of importance

1. **The release does not authenticate the bundle's maker (U1 + U3).** Anyone with the public key can make a bundle the enclave will open, and whoever swaps the public key file on its way to the air-gapped machine reads the validator keys. The one-bundle rule (D11) is the only mitigation of the first; nothing mitigates the second.
2. **Rollback (D12).** An old bundle with old tokens or an old key set stays valid for the life of the KMS key.
3. **The administrator can read everything (D4).** Locking the policy is open decision D-m in `05a-tee-aws.md`.
4. **Everything is in one bundle (U2, D11).** A TLS certificate renewal means remaking the bundle on the air-gapped machine with the validator keys.
5. **Instance credentials (U4, D9).** The parent holds the same credentials the enclave signs with. Attestation is the only thing between the parent and the bundle; the negative tests below show it holds.

## Verified on hardware, 2026-11-24

us-east-2, m6g.xlarge, Amazon Linux 2023 arm64, nitro-cli 1.5.3, stock enclave kernel 4.14.256, Node v24.22.3. All **HW**.

| Fact | Result |
| --- | --- |
| KMS `Decrypt` with `Recipient` on an asymmetric (`RSA_4096`) key | Works. AWS does not document it (05a O15) |
| Signer in the enclave | `Opened the bundles bundles=1, keys=3` about 7 s after the forwarder started |
| Parent, same role, no attestation document | `AccessDeniedException` |
| Policy with one hex digit of PCR2 changed; with PCR3 of another ARN; with another image's PCR0 and PCR2 | `AccessDeniedException`, each on its own |
| A real attestation document of another image | `AccessDeniedException` |
| Bytes that are not an attestation document | `ValidationException: AWS KMS cannot parse the attestation document.` |
| Bundle made with another key's public key | `InvalidCiphertextException: UnknownError` (KMS sends no text) |
| KMS's answer | 493 bytes for a 32-byte plaintext; CMS EnvelopedData with indefinite-length content. `cms.ts` opens it. Kept as test vector `LIVE_KMS_RESPONSE` |
| PCR3 | SHA-384 of 48 zero bytes followed by the role ARN **including its path**. Not the instance profile ARN, not the session ARN. Follows the instance profile at the next enclave launch |
| CloudTrail | A successful `Decrypt` carries the measurements KMS saw (`additionalEventData.recipient`, base64). A denied one carries none |
| New image, same bundle | New measurements into the key policy (`put-key-policy`); the unchanged bundle opened under the other image, and the previous image was denied |
| `bundle create` | Ran in a container with no network and no AWS variables |
| `aws kms get-public-key` | `KeyId` is the full key ARN; `KeySpec` and `CustomerMasterKeySpec` both present |
| `nitro-cli build-enclave` | JSON with `Measurements` on stdout, progress on stderr; `describe-eif` has the same `Measurements` object |
| Enclave start command | `node` without a path does not start: AWS's init searches `/sbin:/usr/sbin:/bin:/usr/bin`. Fixed on main by PR #24; commit `fb24966` here is the same fix |
| Probe | All seven checks passed: vsock, NSM (4465-byte document, 8 ms), TCP and UDP through the forwarder, clean stop |

Not tested: enclave key sizes other than RSA-2048 and any age limit on the document (05a O9); an x86_64 instance; a role with a path through KMS itself (its PCR3 was read from a document only); debug-mode enclaves against KMS; the unit tests on Linux.

## Where the evidence is

| What | Where | Durable |
| --- | --- | --- |
| KMS's real answer and the key that opens it | `packages/remote-signer/test/fixtures/kmsEnvelopes.ts`, `LIVE_KMS_RESPONSE` | Yes |
| Results | The table above; `specs/remote-signer/04-secrets.md` and `05a-tee-aws.md` (O2, O15 and others marked closed) | Yes |
| Resource log of the run, with teardown | `infrastructure/aws/RESOURCE-LOG.md` on main, section `kms-key-release-test` | Yes |
| Raw command outputs of the run | The test agent's transcript, on the user's machine only: `~/.claude/projects/-Users-matthewkeil-dev-chainsafe-high-availability-validator/00c584f6-36dc-423a-b628-df3faaea7171/subagents/agent-acf2202334489bf58.jsonl`. It holds throwaway bearer tokens: do not commit it | No |
| The evidence files and the two evidence archives | **Lost.** The local copies were in a temporary folder that was cleaned; the archives were in the test's S3 bucket, deleted at teardown on 2026-12-10 | — |

## State of the branch against main (2026-12-10)

| Item | State |
| --- | --- |
| Behind main | About 150 commits. Conflicts: `Dockerfile`, `enclave/README.md`, `specs/remote-signer/05a-tee-aws.md`, `specs/remote-signer/TODO.md` (deleted on main) |
| `fb24966` (node path) | Already on main through PR #24: drop it in a rework |
| `050e0a0`, `5785b2b`, `491acde` (HTTPS agent over the platform, AWS client dependencies) | Also in PR #15 and PR #19 (`491acde` there is `dd44c93`). They reach main with whichever merges first |
| `@aws-sdk/client-dynamodb` in `package.json` | Not used on this branch (worksheet K5). It belongs to PR #15 |
| `enclave/README.md` | Main rewrote it for the custom kernel and the reproducible image. The key release section here was written against the stock `nitro-cli` flow |
| Boot floor (PR #22, on main) | The signer refuses duties in the slot it booted in. On main today 22 end-to-end tests of `packages/remote-signer` fail on it; the end-to-end tests of this branch that sign right after boot will fail the same way after a rebase |
| PR #23 (platform interfaces) | Moves the `TeePlatform` interfaces this code is written against (`platform.dial`, `platform.attest`, `hostTrusted`) |
| Source files main has not touched since the branch point | `src/bundle/index.ts`, `keyRelease.ts`, `src/cli/cmds/bundle.ts`, `start.ts`, `enclave.ts`: the code conflicts are small |

## What I would keep, and what I would redo

My opinion, not a decision.

| Keep | Why |
| --- | --- |
| `cms.ts` and its tests, with the live vector | Proven against the real service; strict and bounded |
| The attested `Decrypt` path and its refusals (D8) | Proven on hardware, including the denials |
| Explicit credentials and the pinned SDK client (D7) inside the enclave | In an enclave there is nowhere for the SDK to look, and a lookup would open connections past the platform |
| Offline wrap from the `get-public-key` file | It is the user's model (U1) and it worked without a network |

| Redo | Why |
| --- | --- |
| Who may make a bundle (weakness 1) | The root of the one-bundle rule and of the worksheet's G2, G3, G13. Options not built: sign the bundle with an operator key whose public half is measured or pinned; wrap a symmetric KMS data key so that `kms:Encrypt` is the authority (rejected on 2026-11-24 because it needs the network at create time) |
| Bundle layout (U2, D11) | Decide the config, keys and TLS split first; the rule follows from it |
| Rollback (D12) | Needs a version or a counter the enclave can check |
| The trusted-host path (D10, E2–E4, G11, G12) | Built as a mirror of the Nitro path; the worksheet questions its restrictions |
| The docs | `enclave/README.md` and the 04/05a/06/09 edits were written against a tree main has since reorganised |

## Operator flow as it stands

1. Build the image; keep the measurements `nitro-cli` prints.
2. Terraform creates the `RSA_4096` key with the attestation policy (`6fb4139`; before that, `aws-kms policy-json` printed the policy). `aws kms get-public-key > public-key.json`.
3. On the air-gapped machine: `remote-signer bundle create --out signer-bundle.json --keyRelease.publicKey public-key.json …`.
4. On the parent: `remote-signer start --tee nitro --nitro.eif signer.eif --bundle signer-bundle.json …`.

Steps 1, 3 and 4 and the hand-written form of step 2 ran on hardware on 2026-11-24. The Terraform form of step 2 was not run by this session.
