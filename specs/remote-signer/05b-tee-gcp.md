# 05b — TEE on GCP (Confidential Space)

How the remote signer would run on GCP Confidential Space, end to end. Counterpart of [05a](./05a-tee-aws.md). Checked 2026-11-18.

- `[G#]` = primary source, listed in [Sources](#sources).
- **Unverified** = not confirmed from a primary source or a test; each is in [Open items](#open-items).
- Nothing here has run on GCP. No `gcp-cs` platform code exists.
- Read [Security: the release rule is mutable](#security-the-release-rule-is-mutable) first. It decides whether GCP is a target at all.

## Verdict

| Question | Answer |
| --- | --- |
| Can the signer run unchanged? | Yes. Native TCP, no forwarder, no native addon. New: one `TeePlatform`, one `KeyRelease`, two secret sources. |
| What pins our code? | The OCI image digest, in a workload identity pool provider condition and in the KMS key's IAM binding. |
| Who can defeat the pin without running any code? | Anyone who can change IAM on the key, key ring, pool, project, folder or organization. No lock exists. |
| Consequence for a signer that alone holds the bundle key (our design, D5) | The TEE does not protect the validator keys from the operator's own cloud administrators. Production use needs an explicit decision (D-j). |

## Model

A Confidential Space workload is one container, started by Google's launcher, inside one Confidential VM that boots Google's hardened image. The VM is a normal Compute Engine instance with normal networking.

| Fact | Source |
| --- | --- |
| "Confidential Space requires Confidential VM to work." | [G1] |
| "Confidential VM instances must use AMD SEV, Intel TDX, or Intel TDX with NVIDIA Confidential Computing." SEV-SNP is not listed. | [G1] |
| "The Confidential Space image is a minimal, single-purpose OS." "The image runs the container launcher, which in turn launches a single container." | [G2] |
| Root filesystem and OEM partition (launcher binary) "are immutable and protected by dm-verity". | [G2] |
| Writable partition holding the pulled workload: "dm-crypt encrypts this partition and protects its integrity", "using ephemeral, per-boot keys". | [G2] |
| "External network access, such as SSH, is disabled in the image." Guest agent disabled. | [G2] |
| The launcher "measures the container and its configuration into a PCR". | [G2] |
| Workload operator: "typically has full administrative privileges to the project", "can manage Google Cloud resources such as Compute Engine instances, disks, and networking rules". | [G2] |
| Out of scope for Google: "Attacks on Google Cloud, such as VM escapes." | [G2] |

```mermaid
flowchart LR
  VC["Validator client"]
  ST["Slashing store"]
  SRC["Bundle source"]
  GCA["Google Cloud Attestation"]
  STS["Google STS"]
  KMS["Cloud KMS"]
  MD["Metadata server"]

  subgraph vm["Confidential VM (Google's Confidential Space image)"]
    L["Launcher (Google, measured boot)"]
    subgraph c["Workload container (pinned by image digest)"]
      SIG["node: remote-signer"]
    end
  end

  VC -- "TCP, TLS ends in signer" --> SIG
  SIG -- "unix socket: token request" --> L
  L -- "quote + event log" --> GCA
  GCA -- "signed token" --> L
  SIG -- "token" --> STS
  STS -- "federated access token" --> SIG
  SIG -- "Decrypt" --> KMS
  SIG --> SRC
  SIG --> ST
  L --> MD
```

## Trust boundary

| Component | Trusted | Why |
| --- | --- | --- |
| CPU vendor (Intel TDX, or AMD SEV) | Yes | Memory isolation |
| Google's hypervisor and vTPM | Yes on SEV; less on TDX | On SEV the only attestation root is Google's vTPM. On TDX the launcher extends the container events into RTMR[3] and attests with a TDX quote [G10]. |
| Confidential Space image and launcher | Yes | Google-built. Identified only by `swname`, `swversion`, support attributes. We do not measure it. |
| Google Cloud Attestation | Yes | "verifies the quote, replays the event log, issues the OIDC token" [G2]. Closed service. |
| Google STS, IAM, Cloud KMS | Yes | Evaluate the pin and release the key |
| **Everyone who can change IAM on the key, key ring, pool, provider, project, folder, organization** | **Yes (forced)** | No lock. See the security section. |
| Workload image (Node, signer, CA roots) | Yes | Pinned by digest |
| Workload operator without IAM admin rights, VM metadata, disk, network, DNS, image registry | No | "Instance attributes read from the metadata server are within the attacker's control"; "Anything read from the disk is within the attacker's control"; "An attacker can change the image URL" [G2] |
| Bundle storage | No | Authenticated ciphertext (04) |
| Slashing store | Yes, for safety | TLS + bundle credentials (03) |

Compared with Nitro: more Google software is trusted and unmeasured by us (guest OS, launcher, attestation service), and the key-release rule is weaker.

## Image

The unit pinned is the OCI image digest. One reproducible image serves GCP and Azure, and is the input of the Nitro EIF (image research §7).

| Item | Value | Source |
| --- | --- | --- |
| Measurement | `submods.container.image_digest` | [G6] |
| Registry | Not access-controlled: "the image is assumed to be viewable by everyone". "You must ensure that the workload container image doesn't contain any secrets." | [G2] |
| `image_reference` | Set by the operator (`tee-image-reference`). Not a trust input. Use `…@sha256:<digest>`. | [G4] |
| Launch policy | `LABEL`s in the image, so inside the digest | [G5] |
| Ports | The launcher adds `iptables … INPUT … --dport <port> -j ACCEPT` only for the image's `ExposedPorts` | [G10] `container_runner.go` |
| Entrypoint | Must be set: the launcher refuses when `Args` is not longer than the operator's `Cmd` | [G10] |

Launcher events, in order, for each start [G10] `container_runner.go` `measureContainerClaims`, `cel/cos_tlv.go`:

| Event | Content |
| --- | --- |
| `ImageRefType` | Image reference |
| `ImageDigestType` | Image digest |
| `RestartPolicyType` | Restart policy |
| `ImageIDType` | Image config digest |
| `ArgType` (each) | Final argv |
| `EnvVarType` (each) | Every `NAME=VALUE` of the container, image defaults included |
| `OverrideEnvType`, `OverrideArgType` | Operator overrides |
| `MemoryMonitorType`, `LaunchSeparatorType` | |

| Register | Used when | Source |
| --- | --- | --- |
| vTPM PCR 13 (`CosEventPCR = 13`) | Always | [G10] |
| TDX RTMR[3] (`CosCCELMRIndex = 4`, extended through sysfs, SHA-384) | TDX: "Using TDX RTMR as attestation root." Otherwise: "Using TPM PCR as attestation root." | [G10] `agent/agent.go` |

This answers image research O4: on TDX the container claims are bound to a hardware register; on SEV they are bound only to Google's vTPM. No SEV or SEV-SNP hardware root exists in the launcher's agent [G10].

### Labels we set

| Label | Google default | Ours | Why |
| --- | --- | --- | --- |
| `tee.launch_policy.allow_cmd_override` | `false` | `false` | An operator-chosen argv could select another command or a flag that weakens the measured code |
| `tee.launch_policy.allow_env_override` | none | `REMOTE_SIGNER_LAUNCH_CONFIG` only | See [Launch config](#launch-config) (D-e) |
| `tee.launch_policy.allow_capabilities` | `false` | `false` | |
| `tee.launch_policy.allow_cgroups` | `false` | `false` | |
| `tee.launch_policy.allow_mount_destinations` | none | none | `tee-mount` is tmpfs only; not needed |
| `tee.launch_policy.log_redirect` | `debugonly` | `always` | Otherwise a production signer has no logs. Logs carry no secrets (06). |
| `tee.launch_policy.monitoring_memory_allow` | `debugonly` | `never` | Google: memory metrics "could leak sensitive information" [G5] |
| `tee.launch_policy.nonroot_container` | `unrestricted` | `nonrootonly` | Needs image `confidential-space-261001` or later and operator `tee-nonroot-container=true`; earlier images ignore it and run as root [G5] |
| `EXPOSE` | — | API port and metrics port | Fixed in the digest; `LaunchConfig` ports must equal them |

A disallowed operator setting stops the launch (`env var … is not allowed to be overridden on this image`, `CMD is not allowed to be overridden on this image`) [G10] `launch_policy.go` `Verify`.

Reproducible build: image research §5–§7. Not built (image research O2).

## Boot inside the VM

```mermaid
sequenceDiagram
  participant O as Operator
  participant L as Launcher (in VM)
  participant A as Google Cloud Attestation
  participant S as remote-signer (container)
  O->>L: create VM: Confidential Space image, metadata tee-*
  L->>L: read instance attributes, pull image by reference
  L->>L: check launch policy labels against metadata
  L->>L: extend container events into PCR 13 (and RTMR[3] on TDX)
  L->>A: attest, fetch default token (refreshed before expiry)
  L->>S: start container, open EXPOSEd ports
  S->>S: parse REMOTE_SIGNER_LAUNCH_CONFIG
  S->>L: token requests (key release)
  S->>S: boot steps of 06
```

| Step | Detail | Source |
| --- | --- | --- |
| Production or debug | Kernel command line `confidential-space.hardened=true` → hardened. Debug image: "SSH is enabled", "the operator has root access to the VM". Token: `dbgstat` = `enabled`. | [G10], [G3], [G6] |
| Root container network | "a root container … shares the host network namespace" | [G10] |
| Non-root container network | Own namespace on bridge `br0` (`172.20.0.0/24`), DNAT for exposed ports, egress allowed | [G10] |
| Launcher directory in the container | `/run/container_launcher/`: `teeserver.sock`, `attestation_verifier_claims_token` | [G10] `launcherfile` |
| Restart | `tee-restart-policy`: `Never` (default), `Always`, `OnFailure`; production image only. In the token as `container.restart_policy`. | [G4], [G6] |
| Exit | "the launcher runs a single container and then terminates" | [G2] |

## Operator requirements

| Requirement | Value | Source |
| --- | --- | --- |
| Image | Family `confidential-space`, project `confidential-space-images`. Never `confidential-space-debug`. | [G3], [G4] |
| `--confidential-compute-type` | `TDX` (see hardware below) or `SEV` | [G4] |
| Machine type | TDX: `c3-standard-*`, `c4-standard-*`. SEV: N2D, C2D, C3D, C4D. | [G9] |
| Maintenance | N2D with SEV: `MIGRATE`. All others: `TERMINATE` (no live migration on TDX). | [G4], [G9] |
| Flags | `--shielded-secure-boot`, `--scopes=cloud-platform`, `--service-account=<workload SA>` | [G4] |
| Metadata | `tee-image-reference` (required), `tee-restart-policy`, `tee-container-log-redirect`, `tee-nonroot-container`, `tee-env-REMOTE_SIGNER_LAUNCH_CONFIG` | [G4] |
| Workload service account roles | `roles/confidentialcomputing.workloadUser`, `roles/artifactregistry.reader`, optional `roles/logging.logWriter`. **No KMS role, no bucket role.** | [G4] |
| Operator role | `roles/iam.serviceAccountUser` on that account | [G4] |
| Network | Inbound: VPC firewall to the API port. Outbound: Google APIs (attestation, STS, KMS, registry), the store, bundle source. External IP, or Cloud NAT + Private Google Access. | [G23] (not in Google's Confidential Space pages) |
| Attestation quota | "limited to 5 queries per second per project per region" | [G7] |

### Hardware

| | AMD SEV | Intel TDX |
| --- | --- | --- |
| `hwmodel` | `GCP_AMD_SEV` | `GCP_INTEL_TDX` |
| Attestation root for container claims | Google vTPM only | TDX quote + RTMR[3] [G10] |
| Memory integrity | Not researched here. tee-signer: "SEV without SNP … does not protect its integrity" [G23] | Not researched here |
| Smallest shape seen in use | `n2d-highcpu-2` / `n2d-standard-2` [G23], [G4] | `c3-standard-4` [G23] |

Pin one `hwmodel`. The claim's enumeration also contains `GCP_AMD_SEV_ES` and `GCP_SHIELDED_VM` [G6]; a policy without a `hwmodel` test accepts whatever passes the other tests. Recommended: `GCP_INTEL_TDX`.

## Network

| Method | Implementation |
| --- | --- |
| `listen` | As `none`: `net.createServer` on `0.0.0.0:<port>`. Port must be `EXPOSE`d. |
| `dial` | As `none`: `net.connect` |
| `attest` | HTTP over the unix socket (below). Local I/O, not `dial`. |

- No forwarder, no vsock, no native addon.
- TLS ends in the signer; explicit `ca` per destination (network research §8). The VM network, DNS and firewall are untrusted.
- All signer I/O still goes through `TeePlatform` and the shared `Transport` (05 rule; network research §6).
- Google's Node SDKs are not used: gRPC has no dial hook, `gcp-metadata` ignores the transport, the REST fallback overrides the agent (network research §4). The key-release path is three HTTPS requests on the shared agent.
- Metadata server (`169.254.169.254`, plain HTTP): not needed by the signer. Not a trust input if ever read [G2].
- Client address is available (unlike Nitro).
- UDP is available (NTS, 08 D-g).

## Attestation

Socket: `/run/container_launcher/teeserver.sock` [G7], [G10].

| Request | Result | Source |
| --- | --- | --- |
| `GET http://localhost/v1/token` | Default token, audience `https://sts.googleapis.com` | [G10] `tee_server.go`, `agent.go` |
| `POST http://localhost/v1/token`, `Content-Type: application/json`, body `{"audience": "...", "token_type": "OIDC", "nonces": ["..."]}` | Custom token. `audience` and `token_type` required; unknown fields rejected. | [G7], [G10] |
| File `/run/container_launcher/attestation_verifier_claims_token` | The default token, rewritten by the launcher at 0.8 ± 0.1 of its lifetime | [G10] |

| Field | Limit | Source |
| --- | --- | --- |
| `audience` | ≤ 512 bytes | [G6], [G7] |
| `nonces` | ≤ 6. Each "between 10 and 74 bytes" [G7]; "8 to 88 bytes" [G6]. The two pages disagree: use 64. | |
| `token_type` | `OIDC`, `PKI`, `AWS_PRINCIPALTAGS` | [G7] |
| Lifetime | Not documented. Google's sample token: `exp − iat` = 3600 s. | [G7] |

Token: JWT. `iss` `https://confidentialcomputing.googleapis.com`; keys at `<iss>/.well-known/openid-configuration` → `jwks_uri` [G6], [G7].

| Claim | Values | Pin |
| --- | --- | --- |
| `swname` | `CONFIDENTIAL_SPACE` \| `GCE` | `CONFIDENTIAL_SPACE` |
| `submods.confidential_space.support_attributes` | `LATEST` (~1 month), `STABLE` (~6 months), `USABLE`, `EXPERIMENTAL`; debug images have none | contains `STABLE` |
| `dbgstat` | `disabled-since-boot` \| `enabled` | `disabled-since-boot` |
| `hwmodel` | `GCP_AMD_SEV`, `GCP_AMD_SEV_ES`, `GCP_SHIELDED_VM`, `GCP_INTEL_TDX` | one value |
| `submods.container.image_digest` | | our digest |
| `google_service_accounts` | "validated service accounts running the workload" | the workload account |
| `submods.gce.project_id`, `project_number`, `instance_id`, `zone` | | project number |
| `submods.container.args`, `cmd_override`, `env`, `env_override`, `restart_policy` | `env`: "environment variables and their values that have been explicitly passed to the container" | no |
| `eat_nonce` | Echo of `nonces` | by the relying party |
| `secboot` | always `true` | — |
| `tdx.*`, `attester_tcb` | TDX TCB status | not decided (O8) |

Sources: [G6], [G3], [G8].

Who verifies: Google STS, against the provider's condition. The signer never verifies its own token.

`TeePlatform.attest` (05) on GCP:

| Item | Value |
| --- | --- |
| `Evidence.format` | `gcp-cs-jwt` |
| Binding | One nonce = lower-case hex of `sha256(publicKey ‖ nonce)` (64 bytes). 05's `sha512` rule does not fit the nonce limit. |
| Audience | Caller-chosen. **Refused** when empty, `https://sts.googleapis.com`, or a `//iam.googleapis.com/…` name: a token with such an audience can be exchanged at STS for the signer's KMS access. |

Source of the last rule: [G23] `gcp.go` `CheckIdentityAudience`; Google states the default audience is the STS one [G6].

## Key release (`gcp-kms`)

Cloud KMS has no attestation-aware API. Key release is ordinary IAM, made attestation-dependent by workload identity federation.

Bundle header (04), new type:

```json
{"type": "gcp-kms", "key": "projects/<project>/locations/<loc>/keyRings/<ring>/cryptoKeys/<key>", "provider": "//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>"}
```

`encryptedDataKey` = ciphertext of Cloud KMS `Encrypt` under a symmetric `ENCRYPT_DECRYPT` key.

```mermaid
sequenceDiagram
  participant S as Signer
  participant L as Launcher
  participant A as Google Cloud Attestation
  participant T as sts.googleapis.com
  participant K as cloudkms.googleapis.com
  S->>L: GET /v1/token (unix socket)
  L->>A: quote + event log + instance identity
  A-->>L: token, aud = https://sts.googleapis.com
  L-->>S: token
  S->>T: POST /v1/token (token exchange, audience = provider)
  T->>T: verify signature, issuer, audience, attribute condition
  T-->>S: federated access_token
  S->>K: POST …/cryptoKeys/<key>:decrypt {ciphertext}, Bearer access_token
  K->>K: IAM: cloudkms.cryptoKeyVersions.useToDecrypt for this principal?
  K-->>S: {plaintext}
  S->>S: decrypt bundle, zero key material, drop tokens
```

STS request [G12] (no `Authorization` header; form fields as [G23] `gcp.go` sends them):

| Field | Value |
| --- | --- |
| `grant_type` | `urn:ietf:params:oauth:grant-type:token-exchange` |
| `audience` | The provider name from the header |
| `scope` | `https://www.googleapis.com/auth/cloud-platform` |
| `requested_token_type` | `urn:ietf:params:oauth:token-type:access_token` |
| `subject_token` | The launcher token |
| `subject_token_type` | `urn:ietf:params:oauth:token-type:jwt` |

KMS request [G11]: `POST https://cloudkms.googleapis.com/v1/{name=projects/*/locations/*/keyRings/*/cryptoKeys/*}:decrypt`, body `ciphertext` (base64), optional `additionalAuthenticatedData`; response `plaintext` (base64). Permission `cloudkms.cryptoKeyVersions.useToDecrypt`.

Differences from `aws-kms-nitro` that matter:

| | AWS | GCP |
| --- | --- | --- |
| What KMS checks | The attestation document, in the key policy | An IAM principal. Attestation was checked earlier, by STS. |
| Plaintext data key returned | Encrypted to a key held only in the enclave | In the clear inside TLS, to whoever holds the access token |
| Bearer credentials in the signer | None that release the key | Launcher token (STS audience) and federated access token. Either one releases the key until it expires. |

Rules:

- The STS-audience token goes only to `sts.googleapis.com`; the access token only to Google API hosts. Both over TLS with Google roots as explicit `ca`. Never logged, never returned by `attest`, never written to disk.
- The `key` and `provider` names are validated as whole strings before they enter a URL (the key name is a path).
- The header is untrusted (04): another key or provider only decrypts a bundle its author already controls.
- Anyone holding `useToEncrypt` on the key can make a bundle the signer accepts. Same as `kms:Encrypt` on AWS. Keep encrypt as closed as decrypt.

### Provider and binding

Direct resource access (Google: recommended; "fewer setup steps, tighter access control, and more detailed audit logs") [G8]. No service account impersonation.

```
gcloud iam workload-identity-pools providers create-oidc <provider> \
  --location=global --workload-identity-pool=<pool> \
  --issuer-uri="https://confidentialcomputing.googleapis.com" \
  --allowed-audiences="https://sts.googleapis.com" \
  --attribute-mapping="google.subject=\"gcpcs::\"+assertion.submods.container.image_digest+\"::\"+assertion.submods.gce.project_number+\"::\"+assertion.submods.gce.instance_id,attribute.image_digest=assertion.submods.container.image_digest" \
  --attribute-condition="assertion.swname == 'CONFIDENTIAL_SPACE' \
    && 'STABLE' in assertion.submods.confidential_space.support_attributes \
    && assertion.dbgstat == 'disabled-since-boot' \
    && assertion.hwmodel == 'GCP_INTEL_TDX' \
    && assertion.submods.container.image_digest == 'sha256:<digest>' \
    && '<workload SA email>' in assertion.google_service_accounts"

gcloud kms keys add-iam-policy-binding <key> … \
  --member="principalSet://iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/attribute.image_digest/sha256:<digest>" \
  --role=roles/cloudkms.cryptoKeyDecrypter
```

The mapping, the first two condition lines and the binding are Google's [G8]. The `dbgstat`, `hwmodel`, digest and service-account tests are from Google's list of attributes to check [G8] and tee-signer's provider [G23]. Not run here (O2).

| Rule | Reason |
| --- | --- |
| Digest in the condition **and** in the binding | Two locks; either alone would do [G8], [G23] |
| One provider per pool; one pool per key | "every identity that passes any provider of the pool" joins a pool-wide set [G23] |
| Roles go to the principal set, never to the workload service account | Anyone who may attach that account to an ordinary VM gets its token from the metadata server; the condition would never run [G23]. Google's own example binds the principal set [G8]. |
| Service account in the condition | Without it, anyone can run the same public image in **any** project and pass. Google: "Don't grant access based only on assertions that describe the VM instance"; combine image and instance tests [G8]. |
| Optionally `assertion.submods.gce.project_number == '<number>'` | Narrows to one project. Claim type (string or number) **unverified** (O3). |
| `google.subject` < 127 bytes | [G8] |
| Issuer without trailing slash | As the token's `iss` [G6]; one Google example shows a slash [G8] |
| `STABLE` | Google: "We recommend writing attestation policy based on the `STABLE` attribute." [G3] |

`STABLE` lasts "approximately six months"; "Starting April 1, 2027, the attribute is removed after the lifetime expires" [G3]. A VM keeps the Confidential Space image it was created with. Key release happens only at boot, so a running signer is unaffected, but a restart on an expired image fails. Recreate the VM on the current image at least every few months. **Unverified** on hardware (O4).

## Launch config

Decision D-e. `LaunchConfig` (06) is untrusted and holds no secrets.

| Option | Mechanism | In the token | Verdict |
| --- | --- | --- | --- |
| A. One allowlisted variable | `tee-env-REMOTE_SIGNER_LAUNCH_CONFIG=<JSON>`; label `allow_env_override=REMOTE_SIGNER_LAUNCH_CONFIG` | Yes: name and value in `container.env` / `env_override` of every token | **Recommended** |
| B. Command override | `tee-cmd=[…flags]`; label `allow_cmd_override=true` | Yes: `container.args`, `cmd_override` | Rejected: free-form argv on measured code |
| C. Custom metadata attribute | Signer reads `http://metadata.google.internal/computeMetadata/v1/instance/attributes/<name>` | No | What tee-signer does [G23]. Adds a plain-HTTP client. |

Why A: no network code, typed and parsed once, same shape as Azure (image research §7), and the value is recorded in the attestation. Cost: the value is visible to anyone given a token. tee-signer rejects A because it hands its identity token to every client; if `attest` output ever goes to clients, revisit.

- The entrypoint is fixed: `remote-signer start --tee gcp-cs`, reading `LaunchConfig` from the variable. No other flag is accepted on this platform.
- `LaunchConfig.api.port` and `metrics.port` must equal the `EXPOSE`d ports; otherwise refuse to start.
- `file://` bundles do not exist here (no forwarder, disk is operator-controlled anyway).
- Size limit of a `tee-env-` value: **unverified** (O5).

## Credentials

| Need | Credential |
| --- | --- |
| Cloud KMS, `gs://` and Secret Manager bundle sources | The federated access token. Grant `roles/storage.objectViewer` / `roles/secretmanager.secretAccessor` to the same principal set. Cloud Storage accepts federated principals only on buckets with uniform bucket-level access [G23]. |
| Slashing store | Bundle only (D4) |
| Workload service account token (metadata server) | Never used by the signer. It authorises nothing we rely on. |

No default credential chain, no `gcp-metadata` (05 rule; network research §4).

New secret sources for 04: `gs://bucket/object`, `gcpsm://projects/<p>/secrets/<s>/versions/<v>`. REST over the shared agent. Not written, not tested.

## Clock, entropy, persistence, logs

| Topic | State |
| --- | --- |
| Clock | Google documents nothing on guest clock trust ([G2] is silent; 08). The signing time bound uses store time (03, 08). TDX rules of 08 apply; which clocksource Google's kernel uses is **unverified** (08 O4). |
| Entropy | Not documented by Google. **Unverified** (O6). |
| Persistence | None assumed. "The dm-crypt disk encryption process does allow for rollback attacks" [G2]. The signer keeps no local state; all state is in the store. |
| Logs | `tee-container-log-redirect`: `false` (default), `true`, `cloud_logging`, `serial` [G4]. Needs label `log_redirect=always` on the production image. Operator-readable; no secrets (06). |
| Memory monitoring | Off (label `never`) |

## Operator flow

| Step | Who | Action |
| --- | --- | --- |
| 1 | Release CI | Build the OCI image twice, compare digests, publish image and digest |
| 2 | Operator | Project (ideally dedicated, see security section); enable `compute`, `cloudkms`, `confidentialcomputing`, `iam`, `sts`, `artifactregistry`, `logging` |
| 3 | Operator | Key ring + symmetric key. "Key rings and keys cannot be deleted" [G23]. |
| 4 | Operator | Workload service account with the three roles above, nothing else |
| 5 | Operator | Pool, provider (condition above), key binding to the principal set |
| 6 | Operator machine | `remote-signer bundle create --keyRelease.type gcp-kms …` (needs `useToEncrypt`, then give it up) |
| 7 | Operator | Check the key's effective IAM, inherited bindings included. Enable Data Access audit logs for Cloud KMS. |
| 8 | Operator | Create the VM (flags and metadata above) |
| 9 | Operator | `/upcheck`; launcher log shows the digest |

Upgrade: add the new digest (`image_digest in ['<old>', '<new>']` and a second binding) → recreate the VM → remove the old digest. Revocation = removing a digest; a running old signer keeps its keys until restarted (image research §6).

IAM changes take minutes to apply; a VM created right after the bindings can fail its first boot [G23].

## Failure behaviour

| Event | Result |
| --- | --- |
| Other image, debug image, other hardware, other service account | STS refuses the exchange → no access token → exit 1 |
| Operator sets a disallowed `tee-*` value | Launcher refuses to start the container [G10] |
| Operator changes metadata, disk, network | Denial of service only |
| Expired Confidential Space image (no `STABLE`) or revoked image (`swname` = `GCE` or `RIMS_VALIDATION_FAILED`) | No key at the next start [G3] |
| Launcher or attestation service unreachable | Boot fails; exit 1 |
| **IAM admin rebinds the key or edits the provider** | **Key released outside any TEE. The signer cannot see it.** |
| Token leak (launcher token or access token) | Key release by the holder until expiry |

## Security: the release rule is mutable

The note in tee-signer [G23]:

> "A single-node (1 of 1) signer on GCP is unsafe, and the runner refuses it unless the setup accepts the risk. Cloud KMS has no lock on the rule that releases the sealing key: the rule is the IAM bindings of the WIF pool and the KMS key, and anyone with IAM or KMS admin rights on the project, the pool or the key (folder and organization admins included) can change them at any time, with no attestation in the way. The attacker need not start an image: a changed binding lets any principal, the admin's own account included, decrypt the sealing key outside any TEE …"

Checked against Google's documents. It holds.

| Fact | Source |
| --- | --- |
| IAM roles apply at organization, folder, project, key ring or key; a higher grant covers "all keys in all projects" below | [G13] |
| `roles/cloudkms.admin` contains `cloudkms.cryptoKeys.setIamPolicy` and not `useToDecrypt`: an admin cannot decrypt, but can grant decrypt to itself | [G13] |
| Basic roles `owner`, `editor` "do not separate the ability to manage keys from the ability to use the keys" | [G13] |
| Provider conditions can be changed by `roles/iam.workloadIdentityPoolAdmin` | [G17] |
| Cloud KMS `Decrypt` takes a ciphertext and a principal's permission. No attestation input exists. | [G11] |

Every route to the plaintext data key without running our image:

| Route | Needs |
| --- | --- |
| Add a decrypt binding on the key, key ring, project, folder or organization | `setIamPolicy` at that level |
| Already-inherited decrypt (owner, editor, a broad custom role) | Nothing new |
| Weaken or replace the provider condition, or add a provider to the pool | Pool admin |
| Attach the workload service account elsewhere | Nothing, if roles were wrongly put on the account |

### Candidate controls

| Control | What it does | Closes the gap? |
| --- | --- | --- |
| IAM deny policy | "prevent certain principals from using certain permissions, regardless of the roles they're granted". `cloudkms.googleapis.com/cryptoKeyVersions.useToDecrypt`, `cryptoKeys.setIamPolicy`, `keyRings.setIamPolicy`, `iam.googleapis.com/workloadIdentityPoolProviders.update` are deniable; exception principals can exempt the pool. | **No.** Managed by `roles/iam.denyAdmin` "on the organization". `iam.denypolicies.*` is not in the deniable list, and no lock is documented. Moves the trust from project admins to organization admins. [G16] |
| Organization policy `constraints/iam.workloadIdentityPoolProviders` | Lists allowed issuers; "only limits creating and updating" providers | No. Does not touch KMS bindings; changeable at the organization. [G17] |
| Principal access boundary | Limits which resources a principal set may reach | No. Updatable and deletable; no lock documented; KMS coverage not confirmed. [G18] |
| Key Access Justifications | Reason code per cryptographic operation; approve or deny by code | No. An admin's own decrypt is `CUSTOMER_INITIATED_ACCESS`, the same code as the signer's. Policy is updatable (`kajPolicyConfigs.update`). [G19], [G16] |
| VPC Service Controls | Perimeter "independent of" IAM, "managed at the organization level by default" | No. Mutable; restricts where calls come from, not who may be granted. [G20] |
| Single-tenant Cloud HSM | Quorum approval for instance operations (create, disable, refresh, delete) | No. Keys "can be used for cryptographic operations just like any other Cloud Key Management Service key"; nothing on IAM. [G21] |
| Cloud External Key Manager | Key held outside Google | Not researched (O1) |
| Signer reads the key's IAM policy at start | — | No. Inherited bindings and later changes are invisible to it [G23]. |
| Audit logs | `SetIamPolicy` on a key, provider create and update: Admin Activity, "always written; you can't configure, exclude, or disable them". `Decrypt`: Data Access, "disabled by default". | Detection only. Enable Data Access logs for Cloud KMS and alert on any decrypt whose principal is not the pool, and on every IAM or provider change. [G14], [G15], [G22] |
| Dedicated organization and project with almost no administrators | Fewer people in the trust base | Governance only |
| Threshold signing across clouds | An admin gets one share | Yes, structurally. Excluded by D5. What tee-signer requires on GCP. |
| Own key broker that verifies the Confidential Space token | Google documents custom audiences and nonces for "resources not managed by Google Cloud IAM" [G8] | Moves the rule out of GCP IAM. The broker then needs its own protected, lockable home. Not designed (O7). |

### Other clouds, same question

| Cloud | Can the rule be fixed against the operator's own administrators? | Source |
| --- | --- | --- |
| AWS | Yes, short of AWS Support. "an AWS KMS key policy does not automatically give permission to the account or any of its identities"; without the account statement "IAM policies that allow access to the key are ineffective". A key policy that grants no principal `kms:PutKeyPolicy` (set with `BypassPolicyLockoutSafetyCheck`) cannot be changed by the account: "the key becomes unmanageable and you must contact AWS Support to regain access". tee-signer checks this shape at start and refuses mainnet without it. | [G24], [G23] `protocol.md` "Key rule lock" |
| Azure | Yes. "An immutable release policy cannot be changed or updated after being marked immutable. Release policies are mutable by default." | [G25] |
| GCP | No | above |

### Conclusion

1. On GCP the measurement is enforced by mutable IAM. Whoever administers IAM on the key's ancestry can read the bundle data key, and with it every validator key in the bundle, without any TEE and without touching the signer.
2. Our signer is the sole holder of that key (no threshold, D5). So on GCP the TEE protects against the VM host and an operator **without** IAM administration rights. It does not protect against the operator's cloud administrators, or against whoever compromises one of their accounts.
3. No Google control found closes this. Deny policies and a dedicated organization shrink the set of people; audit logs detect after the fact.
4. This is a weaker guarantee than Nitro with a locked key policy or Azure with an immutable release policy. It is still stronger than `--tee none` with `aws-kms` (04), where plain IAM releases the key to any process.
5. Recommendation: do not ship `gcp-cs` as a production target on equal footing. If built, the signer refuses `gcp-kms` on mainnet unless the bundle carries an explicit acceptance, and the docs state the trust base in these words. Decision D-j.

Slashing safety is unaffected by this weakness only while the attacker uses our signer; a stolen key is signed with elsewhere, outside every check.

### Further GCP notes from tee-signer

| Note | Applies to us |
| --- | --- |
| A token with the STS audience "could be traded at STS for the workload's KMS access"; never hand it out [G23] | Yes: `attest` audience rule above |
| Roles on the service account bypass the condition [G23] | Yes: binding rule above |
| `tee-env-*` values "are copied into every attestation token" [G23] | Yes: Launch config, option A cost |
| A setup naming another project's provider and key "would release the sealing key through a project its author holds"; runner checks the token's project against the setup [G23] | No: our header is untrusted and holds only the wrapped data key; another project's key cannot unwrap this bundle |
| A holder of encrypt alone can plant a sealing key or a forged state copy [G23] | Partly: encrypt on the key = ability to author a bundle. No stored sealed state here. |
| Operator can roll back the disk; restart floor needed [G23], [G2] | No local state; the store carries the watermark |
| SEV has no memory integrity; production on TDX only; one chip family per share [G23] | Yes: pin `GCP_INTEL_TDX` |
| Launcher opens only `EXPOSE`d ports; without it "every connection … times out" [G23] | Yes |
| `google.subject` over 127 bytes fails [G23], [G8] | Yes |
| Guest clock not trusted; NTS [G23] | 08 |
| "Physical attacks (TEE.Fail, Battering RAM) are outside Google's stated threat model." [G23] | Yes. Not found in Google's pages read here (O9). |

## Prior art: Lido tee-signer on GCP

`lidofinance/tee-signer` @ `5f968db` (pre-release) [G23].

| Topic | tee-signer | Here |
| --- | --- | --- |
| Image | `FROM scratch`, one static Go binary | Node runtime + JS; larger measured surface |
| Key model | Threshold shares; 1 of 1 refused on GCP without two acceptances | One signer holds the bundle key (D5) → D-j |
| What KMS wraps | A data key generated in the VM, stored with sealed shares | The bundle's data key, wrapped by the operator's tool |
| AAD | `setup_hash` in every KMS call | None proposed; the bundle AEAD authenticates the payload |
| Per-deployment config | Metadata attribute `signer-setup`, hash-bound | One allowlisted env variable (D-e) |
| Access | Federated token directly; roles on the pool-wide set; digest in the condition | Same, plus the digest in the binding |
| SDKs | None (standard library) | None (three HTTPS calls) |
| Hardware | TDX in production | TDX |
| Labels | `allow_cmd_override=false`, no env override, `log_redirect=always`, `monitoring_memory_allow=never` | Same, plus one env name and `nonrootonly` |
| Clock | NTS quorum | Store time (08) |
| State | Local files + encrypted state copy + locked mark log | None local; shared slashing store |

## Differences from 04, 05, 06 and the research

Pending edits. This document changes no other file.

| Where | Text | This document |
| --- | --- | --- |
| 05 "Later" table | GCP row marked "Not verified against provider docs" | Verified; add `gcp-cs`, format `gcp-cs-jwt`, release `gcp-kms`, and the mutable-rule caveat |
| 05 Rules | "platforms with 64 bytes of report data set `sha512(publicKey ‖ nonce)`" | GCP tokens take nonces of 10–74 bytes: hex `sha256` |
| 05 Interface | `Evidence.format` example `"gcp-oidc"` | `gcp-cs-jwt` |
| 04 Key release table | "later: GCP Cloud KMS via Confidential Space" | `gcp-kms`: header fields, STS exchange, plaintext returned to a bearer token |
| 04 | "Cloud API credentials … from the instance metadata service through `platform.dial`" | GCP: launcher socket → STS. Metadata server not used. |
| 04 Secret sources | `file://`, `s3://`, `awssm://` | Add `gs://`, `gcpsm://` |
| 06 `--tee` | `none` \| `mock` \| `nitro` | Add `gcp-cs`; flags replaced by one env variable; ports fixed by `EXPOSE` |
| Image research §2 labels | `log_redirect`, `monitoring_memory_allow`: "Leave default" | `always`, `never` |
| Image research §2 condition | No `hwmodel`, digest or service-account test in the condition | Add them |
| Image research O4 | TDX binding unverified | Answered: RTMR[3] + TDX quote on TDX; vTPM only on SEV [G10] |
| 03 / PR #2 stores | S3, DynamoDB, Postgres | On GCP only Postgres is native. No GCS or Firestore backend (O10). |

## Decisions needed

| # | Decision | Options |
| --- | --- | --- |
| D-j | Is GCP a production target for a sole-key-holder signer? | No / only with explicit acceptance in the bundle (recommended if built) / only with an external key broker |
| D-e | `LaunchConfig` on GCP | One allowlisted env variable (recommended) / metadata attribute. `allow_cmd_override=false` either way. |
| D-k | Hardware | TDX only (recommended) / also SEV |
| D-l | Pin the project number and service account in the condition | Both (recommended) |

## Open items

| # | Item | How to close |
| --- | --- | --- |
| O1 | Cloud External Key Manager: can an external key manager enforce its own, lockable policy on each decrypt? | Read the EKM documents |
| O2 | The provider condition and binding above, on a real project; exact STS errors | Deploy once |
| O3 | Type of `assertion.submods.gce.project_number` in a condition | Deploy once |
| O4 | Restart behaviour once the VM's image loses `STABLE` | Google documents; test |
| O5 | Size limit of a `tee-env-` value and of the token carrying it | Test |
| O6 | Entropy source in a Confidential Space guest | Google documents; kernel config of the image |
| O7 | Key broker verifying Confidential Space tokens | Design, if D-j picks it |
| O8 | Whether to pin TDX TCB claims (`tdx.gcp_attester_tcb_status`) | Read Google's guidance |
| O9 | Google's statement on physical attacks and on SEV memory integrity | Find the Google page; tee-signer cites it without a link |
| O10 | A slashing store native to GCP | Out of scope here |
| O11 | Token lifetimes (launcher token, STS access token) | Read `exp` / `expires_in` on a real run |
| O12 | Audit logging of STS token exchanges | Not found in the IAM audit page |
| O13 | Pricing of Confidential Space | Google's pricing page returned 404; tee-signer estimates about 0.09 USD per hour for a 2-vCPU SEV VM [G23] |
| O14 | Node 24 memory need against the smallest shapes; non-root mode with our image | Test |
| O15 | Clocksource of Google's guest kernel; visibility in the token | 08 O4 |

## Sources

Fetched 2026-11-18.

| # | Source |
| --- | --- |
| G1 | Google, Confidential Space overview — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-overview |
| G2 | Google, Confidential Space security overview — https://docs.cloud.google.com/docs/security/confidential-space |
| G3 | Google, Confidential Space images — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-images |
| G4 | Google, Deploy workloads — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/deploy-workloads |
| G5 | Google, Launch policies — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/launch-policies |
| G6 | Google, Attestation token claims — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/token-claims |
| G7 | Google, Connect to external resources — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/connect-external-resources |
| G8 | Google, Create and grant access to confidential resources — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-grant-access-confidential-resources |
| G9 | Google, Confidential VM supported configurations — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/supported-configurations |
| G10 | google/go-tpm-tools @ `f9b0137` (2026-11-18): `launcher/container_runner.go`, `launcher/spec/{launch_spec,launch_policy}.go`, `launcher/teeserver/tee_server.go`, `launcher/launcherfile/launcherfile.go`, `launcher/image/10-workload.conf`, `agent/agent.go`, `cel/cos_tlv.go` |
| G11 | Google, Cloud KMS REST `cryptoKeys.decrypt` — https://docs.cloud.google.com/kms/docs/reference/rest/v1/projects.locations.keyRings.cryptoKeys/decrypt |
| G12 | Google, Security Token Service REST `token` — https://docs.cloud.google.com/iam/docs/reference/sts/rest/v1/TopLevel/token |
| G13 | Google, Cloud KMS permissions and roles — https://docs.cloud.google.com/kms/docs/reference/permissions-and-roles |
| G14 | Google, Cloud KMS audit logging — https://docs.cloud.google.com/kms/docs/audit-logging |
| G15 | Google, Cloud Audit Logs overview — https://docs.cloud.google.com/logging/docs/audit |
| G16 | Google, IAM deny policies — https://docs.cloud.google.com/iam/docs/deny-overview ; Deny access to resources — https://docs.cloud.google.com/iam/docs/deny-access ; Permissions supported in deny policies (page searched in full) — https://docs.cloud.google.com/iam/docs/deny-permissions-support |
| G17 | Google, Manage workload identity pools and providers — https://docs.cloud.google.com/iam/docs/manage-workload-identity-pools-providers |
| G18 | Google, Principal access boundary policies — https://docs.cloud.google.com/iam/docs/principal-access-boundary-policies |
| G19 | Google, Key Access Justifications overview — https://docs.cloud.google.com/assured-workloads/key-access-justifications/docs/overview ; justification codes — https://docs.cloud.google.com/assured-workloads/key-access-justifications/docs/justification-codes |
| G20 | Google, VPC Service Controls overview — https://docs.cloud.google.com/vpc-service-controls/docs/overview |
| G21 | Google, Single-tenant Cloud HSM — https://docs.cloud.google.com/kms/docs/single-tenant-hsm |
| G22 | Google, IAM audit logging — https://docs.cloud.google.com/iam/docs/audit-logging |
| G23 | lidofinance/tee-signer @ `5f968db`: `README.md`, `platform-gcp/README.md`, `platform-gcp/deploy/{README.md,Dockerfile}`, `platform-gcp/gcp/gcp.go`, `signer-protocol/docs/protocol.md` ("Key rule lock"), `slashing-log/docs/marklog.md` ("What it does not cover"), `tee-signer/docs/runner.md` |
| G24 | AWS KMS, Default key policy — https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-default.html |
| G25 | Microsoft, `az keyvault key` (`--immutable`) — https://learn.microsoft.com/en-us/cli/azure/keyvault/key |

Research documents: [network I/O through `TeePlatform`](../research/network-io-through-tee.md), [image measurement](../research/image-measurement.md).
