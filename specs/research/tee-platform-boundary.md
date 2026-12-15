# TEE Platform Boundary

Research for the remote signer. For each candidate platform: what the code inside the TEE gets natively, what must cross the boundary, and what has to run outside. From that, the shape of a provider-agnostic `Platform` (inside) and `PlatformHost` (outside).

Follows the [platform survey](./tee-platform-survey.md). Checked 2026-12-02. Claims cite [Sources](#sources) (`[B#]`). **Unverified** = not confirmed from a primary source this session; see [Open items](#open-items). The interface in [Shape](#shape) is a starting point for discussion, not a specification.

## Candidates

| # | Platform | Evidence | Key release | Our host process | Testable without hardware |
| --- | --- | --- | --- | --- | --- |
| 1 | AWS Nitro Enclaves (built) | Nitro document | AWS KMS | Launcher + full bridge | Yes |
| 2 | Azure confidential containers (ACI) | Raw SEV-SNP report | MAA + Key Vault / Managed HSM | None | Yes |
| 3 | GCP Confidential Space (TDX) | Google-signed token | STS + Cloud KMS | None | Yes |
| 4 | AWS Nitro Sandboxes | Nitro document | AWS KMS | Launcher + partial bridge | Yes |
| 5 | Bare metal SEV-SNP | Raw SEV-SNP report | Self-run broker | Launcher + partial bridge | Rented bare metal (OCI, Latitude) |
| 6 | Bare metal Intel TDX | TDX quote | Self-run broker | Launcher + quote service + partial bridge | Rented bare metal; GCP TDX VM for the guest half |
| — | EC2 instance attestation (NitroTPM) | Nitro document | AWS KMS | None | Yes. Optional: weaker isolation [B10] |
| — | Raw confidential VMs on GCP / Azure / AWS | Report covers provider firmware | None native | None | Not a target on their own: no first-party field pins our image (survey) |
| — | Intel SGX | — | — | — | Dropped |

Reasons for the order:

- 2 and 5 share the SEV-SNP evidence code. ACI exposes `/dev/sev-guest` to the container [B20], so the SNP attester and verifier can be built and tested in a cloud before any hardware.
- 2 and 3 need no host half. They test that `Platform` works with every capability native.
- 4 reuses Nitro attestation and KMS, but has its own network. It tests a host half that launches without proxying traffic.
- 5 and 6 are the self-hosting path. They need the launcher, a key broker and a rollback anchor that we supply.

## What each platform provides

"Native" = available inside the TEE through ordinary OS interfaces. "Bridge" = must be carried across by a process of ours outside. Every native network, disk and clock is still controlled by the host or provider: native means reachable, not trusted.

| Capability | Nitro Enclaves | Nitro Sandboxes | Azure ACI | GCP Confidential Space | Bare metal SEV-SNP | Bare metal TDX |
| --- | --- | --- | --- | --- | --- | --- |
| Inbound TCP | Bridge (vsock only) [B1] | Native NIC; host must forward ports to it [B4] | Native; ports in the deployment [B21] | Native; ports from image `EXPOSE` [B30] | Native (virtio-net) [B40] | Native (virtio-net) [B50] |
| Outbound TCP / UDP | Bridge [B1] | Native through host NAT [B4] | Native [B21] | Native [B30] | Native [B40] | Native [B50] |
| Host channel | vsock [B1] | vsock [B3] | None | None (launcher socket is inside the VM) [B31] | vsock, used by Kata and dstack [B41] | vsock [B41] |
| Evidence interface | `/dev/nsm` ioctl [B2] | `/dev/nsm` ioctl [B5] | `/dev/sev-guest` ioctl [B20] | HTTP on `/run/container_launcher/teeserver.sock` [B31] | `/dev/sev-guest` or configfs-tsm [B42] | configfs-tsm; host must produce the quote [B51] |
| Bound data | `public_key`, `nonce`, `user_data` fields [B2] | Same [B5] | 64 bytes; ACI convention is SHA-256 of a JWK set [B22] | `nonces`: up to 6 of 10–74 bytes; no report data [B31] | 64 bytes [B42] | 64 bytes [B51] |
| Evidence helper outside | None | None | None (certs from files in the container) [B22] | None | Optional cert cache [B43] | Required: quote service, PCCS, platform registration [B52] |
| Key release | AWS KMS `Recipient` [B6] | AWS KMS `Recipient` [B5] | MAA token → vault `release` [B23] | Token → STS → Cloud KMS [B32] | Broker we run (Trustee or own) [B44] | Broker we run [B44] |
| Cloud identity | Host passes instance-role credentials in | Host passes them in, or NAT to KMS [B5] | Managed identity from IMDS [B23] | Federated token from the launcher [B32] | — | — |
| Launch parameters, measured | Image only | Kernel cmdline in PCR0 [B5] | Env, command, mounts fixed by CCE policy hash [B24] | `tee-env-*`, `tee-cmd` as token claims, gated by image labels [B33] | Kernel cmdline (`kernel-hashes`), 32-byte `HOST_DATA` [B45] | `MRCONFIGID`, `MROWNER`, `MROWNERCONFIG`; cmdline in RTMRs [B53] |
| Launch parameters, unmeasured | Bridge (vsock) | vsock or host metadata [B3] | Env values declared as regex [B24] | Metadata server [B33] | Host channel | Host channel |
| Runtime measurement register | PCR16–31 [B5] | PCR16–31 [B5] | None | Launcher-owned | None [B46] | RTMR[3] [B53] |
| Local disk | None [B1] | Host-readable block devices [B4] | Ephemeral [B25] | tmpfs only [B34] | Host-readable virtual disk [B47] | Host-readable virtual disk [B54] |
| Rollback protection | None | None [B7] | None [B25] | None [B34] | None [B47] | None [B54] |
| Monotonic counter | Undocumented by AWS [B8]; accepted in [08](../remote-signer/08-clock.md) | Undocumented [B8] | Undocumented | Undocumented | Host-controlled unless SecureTSC [B48] | TSC guaranteed monotonic by the TDX module [B55] |
| Wall clock | None trusted | None trusted | Host | Provider NTP [B35] | Host [B40] | Host; Intel: use an authenticated time server [B55] |
| Entropy | NSM `GetRandom` [B2] | NSM `GetRandom`; virtio-rng rejected [B9] | Undocumented | Undocumented | RDRAND [B49] | RDRAND, outside host control [B55] |
| Logs out | Bridge | No console in production; vsock or network [B4] | stdout to the operator; can be disabled by policy [B26] | Cloud Logging, only if the image label allows [B36] | Serial to host | Serial to host |
| Stop signal | Bridge | No graceful external stop; vsock or network [B4] | Listed signals only [B24] | SIGTERM, 120 s [B30] | Host channel or ACPI | Host channel or ACPI |
| Starts the TEE | Our host process (`nitro-cli`) | Our host process (Firecracker) [B4] | Provider control plane | Provider control plane | Our host process (QEMU) [B45] | Our host process (QEMU) [B53] |

## Findings

1. **Network is the exception, not the rule.** Only Nitro Enclaves lacks a network. Every other candidate has ordinary sockets. The network bridge is one implementation of a capability, not the centre of the design.
2. **A host half is still needed wherever we start the TEE ourselves.** Nitro Enclaves, Nitro Sandboxes and both bare-metal platforms need a process that launches with measured arguments, watches, stops, and delivers unmeasured launch parameters. On managed platforms the provider does this and there is no host half at all.
3. **The host half has three separable jobs:** launching, bridging capabilities the TEE lacks, and helping with evidence (TDX quote service, certificate caches). Each platform needs a different subset. None of the three has to be trusted [B43][B52].
4. **Evidence and key release are separate axes.** SEV-SNP evidence pairs with Key Vault on ACI and with our own broker on bare metal. Nitro evidence pairs with KMS on three platforms. The interface is common (`PlatformKey`); the implementation is per release service, not per platform. A platform is composed with one.
5. **Binding a key into evidence differs per platform.** Nitro has named fields. SNP and TDX have 64 raw bytes. Confidential Space has only nonces in a token. ACI expects a specific hash of a JWK set. The platform must own the binding; the caller passes the public key and nonce and gets evidence back.
6. **No platform offers rollback-protected storage.** Local disk, where it exists, is readable and replaceable by the host. Anti-slashing state must stay in an external store reached over the network, on every platform. Local disk is not a required capability.
7. **Time splits in two.** A monotonic counter may be trustworthy (TDX; SNP with SecureTSC) or merely accepted (Nitro). Wall time is never trustworthy from the host on any platform. The existing quorum clock over authenticated time sources stays; the platform supplies only the counter and says how far it can be trusted.
8. **One "host is trusted" flag is too coarse.** What is trusted varies per capability and per platform (counter, entropy, disk, who launched). Each capability should state its own trust.
9. **Launch parameters come in two kinds.** Measured (part of the attested identity) and unmeasured (untrusted operator input). All platforms have the unmeasured kind. The measured kind exists everywhere except Nitro Enclaves, in a different form each time.
10. **Cloud credentials are a provider concern.** On AWS the host hands them in; on Azure and GCP the TEE fetches them itself. They belong inside the `PlatformKey` implementation, not in `LaunchConfig`.

## Shape

The interfaces are now code in [`packages/tee-platform`](../../packages/tee-platform/README.md), which is the source of truth; the sketch below is the reasoning behind it and may lag in detail.

Two sides. `Platform` is what the application sees inside the TEE. `PlatformHost` exists only on platforms where we run a process outside.

```ts
/** Inside the TEE. The only way the application reaches the outside world. */
interface Platform {
  name: string;
  /** Untrusted byte transport. Callers layer TLS and authenticate peers themselves. */
  network: {
    listen(port: number): Promise<Listener>;
    dial(host: string, port: number): Promise<Duplex>;
    dialDatagram(host: string, port: number): Promise<DatagramSocket>;
  };
  /** Evidence bound to a key and nonce. The platform owns the binding layout. */
  attestation: {
    formats: readonly string[];
    attest(opts: {publicKey?: Uint8Array; nonce?: Uint8Array}): Promise<Evidence>;
  };
  /** Elapsed time only. Wall time is derived by the application from authenticated sources. */
  clock: {
    now(): bigint;
    trust: "hardware" | "accepted" | "host";
  };
  entropy: {
    seed(bytes: number): Promise<Uint8Array>;
  };
  launch: {
    /** Untrusted operator input. Validated by the application. */
    config(): Promise<LaunchConfig>;
    /** Values covered by the attestation, where the platform has them. */
    measured?(): Promise<Record<string, string>>;
  };
  lifecycle: {
    log(line: string): void;
    ready(): void;
    /** Resolves when the outside asks for a stop, or the outside is gone. */
    stopRequested: Promise<void>;
  };
  /** The release service. Composed in at construction, default per platform. */
  keys: PlatformKeyService; // name, accepts (evidence formats), get(ref): PlatformKey
  /** An encrypted bundle. Pairs a source, the key its envelope names, and a codec. */
  secret<T>(spec: SecretSpec<T>): PlatformSecret<T>;
}

/** One key in a release service, usable only with evidence. One implementation per service. */
interface PlatformKey {
  ref: string; // KMS ARN, vault key URL, broker key id
  /** Unwrap a data key. `context` is authenticated, not secret. */
  unwrap(wrapped: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
}

/** Common on-wire form of every bundle. Not secret; may come from an untrusted source. */
interface SecretEnvelope {
  name: string; // bundle type, bound as AEAD associated data
  version: number;
  keyRef: string;
  wrappedDataKey: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

/** Where an envelope comes from. One implementation per location, not per platform. */
interface SecretSource {
  fetch(name: string): Promise<SecretEnvelope>; // launch config, file, object store, URL
}

interface SecretSpec<T> {
  name: string;
  source: SecretSource;
  /** Parse and validate plaintext. Same `T` on every platform. */
  decode(plaintext: Uint8Array): T;
}

interface PlatformSecret<T> {
  name: string;
  open(): Promise<T>; // fetch → keys.get(envelope.keyRef).unwrap → decrypt → decode
}

/** Outside the TEE, untrusted. Absent on managed platforms. */
interface PlatformHost {
  name: string;
  /** Start the TEE with its measured arguments, watch it, stop it. */
  launcher: {
    start(spec: LaunchSpec): Promise<TeeInstance>;
    stop(instance: TeeInstance): Promise<void>;
  };
  /** The channel to the TEE, where one exists (vsock, unix socket). */
  channel?: Channel;
  /** What this host serves over the channel. */
  services: readonly HostService[];
}

type HostService =
  | {kind: "launch-config"}
  | {kind: "lifecycle"} // logs in, stop out, liveness
  | {kind: "network"} // TCP and UDP proxy
  | {kind: "evidence-helper"}; // certificate cache, quote service
```

Each `Platform` capability has two possible implementations: **native** (direct OS call) or **bridged** (a client for a `HostService` over the channel). A platform is a choice per capability.

| Platform | `network` | `attestation` | `launch.config` | `lifecycle` | `PlatformHost` services |
| --- | --- | --- | --- | --- | --- |
| Nitro Enclaves | Bridged | Native (NSM) | Bridged | Bridged | launch-config, lifecycle, network |
| Nitro Sandboxes | Native | Native (NSM) | Bridged | Bridged | launch-config, lifecycle |
| Azure ACI | Native | Native (SNP) | Native (env) | Native (stdio, signals) | No host |
| GCP Confidential Space | Native | Native (launcher socket) | Native (env) | Native (stdio, signals) | No host |
| Bare metal SEV-SNP | Native | Native (SNP) | Bridged | Bridged | launch-config, lifecycle, evidence-helper (optional) |
| Bare metal TDX | Native | Native + host quote service | Bridged | Bridged | launch-config, lifecycle, evidence-helper |
| None (plain process) | Native | Throws | Native (argv) | Native | No host |

What this implies for the build:

- One bridge protocol over an abstract `Channel`, with independent services. The POC forwarder already has all four services; they become separable.
- Bridged and native implementations of each capability are written once and shared. A new platform is mostly a new attester plus a launcher.
- Secrets split three ways: where the envelope is stored (`SecretSource`), which key opens it (`PlatformKey`, named by the envelope), and what is inside (`decode`). Each bundle can have its own key, and so its own release policy. Sources are untrusted: the envelope binds name and version, but nothing local stops a host replaying an older envelope (finding 6).
- `PlatformKey` has four implementations for six platforms: AWS KMS (Enclaves, Sandboxes), Azure SKR (ACI), GCP KMS (Confidential Space), broker (bare metal SNP and TDX). Each uses `platform.attestation` and `platform.network`.
- Stores do not go through a platform storage capability. They use `platform.network`.

## Open items

| # | Item | How to close |
| --- | --- | --- |
| P1 | Which of candidates 2–6 to build first | Decide. ACI gives the SNP attester without hardware; Sandboxes is the smallest step from the POC. |
| P2 | Key broker for bare metal: Trustee, or our own minimal verifier, and where it runs (it is the one component that must be trusted) [B44] | Design decision before candidate 5 |
| P3 | Rollback anchor for self-hosters with no cloud store | Design decision before candidate 5 |
| P4 | Measured launch parameters: does the application need them, or is the bundle enough | Decide with the bundle design (04) |
| P5 | Runtime measurement register (PCR16–31, RTMR[3]) as a capability; SNP has none | Only if a use appears |
| P6 | Counter trust on Sandboxes, ACI and Confidential Space is undocumented | Probe on each platform, as done for Nitro |
| P7 | Whether RDRAND can be forced to fail or be intercepted under SNP | AMD GHCB specification |
| P8 | TDX sealing key (`TDG.MR.KEY.GET`): reported by dstack only [B56] | Intel TDX module specification |
| P9 | Confidential Space raw-evidence endpoint (`/v1/evidence`) is behind an experiment flag [B37] | Test on a current image |
| P10 | Sandboxes inbound networking and the guest clock source are undocumented [B4][B8] | Test on an instance |
| P11 | Bare-metal SNP certificate delivery from the host: QEMU option not in upstream [B43] | Fall back to guest or verifier fetching from AMD KDS |

## Sources

- [B1] AWS, Nitro Enclaves concepts — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html
- [B2] AWS, NSM API — https://github.com/aws/aws-nitro-enclaves-nsm-api
- [B3] AWS, Nitro Sandboxes attestation (vsock to the parent) — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitro-sandboxes-attestation.html
- [B4] AWS, Nitro Sandboxes; running Firecracker — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nitro-sandboxes.html ; https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitro-sandboxes-run-firecracker.html
- [B5] As [B3]: PCR table, KMS flow, credentials
- [B6] AWS KMS, cryptographic attestation — https://docs.aws.amazon.com/kms/latest/developerguide/cryptographic-attestation.html
- [B7] As [B4]: "The parent instance can read every block device that it presents"
- [B8] No clock source stated in [B1], [B4] or the Firecracker sandbox docs — https://github.com/firecracker-microvm/firecracker/blob/firecracker-v1.18/docs/nitro-sandboxes/features.md
- [B9] As [B8]: virtio-rng rejected in confidential mode
- [B10] AWS, isolating data from operators — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/isolate-data-operators.html
- [B20] microsoft/hcsshim, guest spec (SNP device added to every container) — https://github.com/microsoft/hcsshim
- [B21] Microsoft, container groups — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-container-groups
- [B22] microsoft/confidential-sidecar-containers — https://github.com/microsoft/confidential-sidecar-containers
- [B23] Microsoft, Secure Key Release with confidential containers on ACI — https://learn.microsoft.com/en-us/azure/confidential-computing/skr-flow-confidential-containers-azure-container-instance
- [B24] Azure CLI `confcom` extension — https://github.com/Azure/azure-cli-extensions/blob/main/src/confcom/azext_confcom/README.md
- [B25] Microsoft, ACI volumes — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-volume-emptydir
- [B26] Microsoft, ACI logs — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-get-logs
- [B30] Google, create and customize workloads — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-customize-workloads
- [B31] Google, connect to external resources — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/connect-external-resources
- [B32] Google, create and grant access to confidential resources — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-grant-access-confidential-resources
- [B33] Google, metadata variables; launch policies — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/metadata-variables ; https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/launch-policies
- [B34] Google, Confidential Space security overview — https://docs.cloud.google.com/docs/security/confidential-space
- [B35] Google, configure NTP — https://docs.cloud.google.com/compute/docs/instances/configure-ntp
- [B36] Google, monitor and debug — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/monitor-debug
- [B37] google/go-tpm-tools, launcher teeserver — https://github.com/google/go-tpm-tools/blob/main/launcher/teeserver/tee_server.go
- [B40] Linux kernel, confidential computing threat model — https://docs.kernel.org/security/snp-tdx-threat-model.html
- [B41] Kata architecture; dstack CVM boundaries — https://github.com/kata-containers/kata-containers/blob/main/docs/design/architecture/README.md ; https://github.com/Dstack-TEE/dstack/blob/master/docs/security/cvm-boundaries.md
- [B42] Linux kernel, SEV guest API; configfs-tsm — https://docs.kernel.org/virt/coco/sev-guest.html ; https://www.kernel.org/doc/Documentation/ABI/testing/configfs-tsm-report
- [B43] virtee/snphost; Edgeless Contrast collateral proxy — https://github.com/virtee/snphost/blob/main/README.md ; https://docs.edgeless.systems/contrast/howto/collateral-proxy
- [B44] Confidential Containers, Trustee and attestation — https://github.com/confidential-containers/trustee/blob/main/kbs/docs/kbs_attestation_protocol.md ; https://confidentialcontainers.org/docs/attestation/
- [B45] QEMU, `sev-snp-guest` object; SEV docs — https://github.com/qemu/qemu/blob/master/qapi/qom.json ; https://www.qemu.org/docs/master/system/i386/amd-memory-encryption.html
- [B46] dstack, AMD SEV-SNP — https://github.com/Dstack-TEE/dstack/blob/master/docs/amd-sev-snp.md
- [B47] dstack security model; CoCo secure storage — https://github.com/Dstack-TEE/dstack/blob/master/docs/security/security-model.md ; https://github.com/confidential-containers/guest-components/blob/main/confidential-data-hub/docs/SECURE_STORAGE.md
- [B48] Linux, SEV #VC handling and SecureTSC — https://github.com/torvalds/linux/blob/master/arch/x86/coco/sev/vc-handle.c
- [B49] Linux, confidential guest RDRAND requirement — https://github.com/torvalds/linux/blob/master/arch/x86/coco/core.c
- [B50] Intel, Linux guest hardening: virtio is host-controlled — https://intel.github.io/ccc-linux-guest-hardening-docs/security-spec.html
- [B51] Linux kernel, TDX guest API — https://docs.kernel.org/virt/coco/tdx-guest.html
- [B52] Intel, TDX enabling guide, infrastructure setup — https://cc-enabling.trustedservices.intel.com/intel-tdx-enabling-guide/02/infrastructure_setup/
- [B53] QEMU, `tdx-guest` object; Linux TDX measurement sysfs — https://www.qemu.org/docs/master/system/i386/tdx.html ; https://github.com/torvalds/linux/blob/master/Documentation/ABI/testing/sysfs-devices-virtual-misc-tdx_guest
- [B54] As [B50]: dm-crypt and dm-integrity "do not provide rollback protection"
- [B55] As [B50]: TSC, kvmclock, RDRAND statements
- [B56] dstack, TDX seal key provider — https://github.com/Dstack-TEE/dstack/blob/master/docs/tdx-seal-key-provider.md
