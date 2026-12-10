# LEGO Grant Proposal: Lodestar Remote-Signer

A high-availability Ethereum validator signer for cloud and on-prem TEEs, from the Lodestar team at ChainSafe. Response to [RFP 12209](https://research.lido.fi/t/rfp-open-ethereum-validator-signers-for-on-prem-and-isolated-hardware/12209).

## Summary

Lodestar Signer keeps validator keys and every signing decision inside a hardware boundary. Root on the host yields neither the key nor a slashable signature.

- **Support for major TEEs.** One codebase for AMD SEV-SNP and Intel TDX, both on-prem and in the cloud, plus AWS Nitro Enclaves and Nitro Sandboxes, GCP Confidential Space and Azure confidential containers.
- **Built for institutions.** Designed to handle 10,000 validators per deployment. N identical signers behind a load balancer; any one of them can carry the full load. Or threshold signing with N of M shares.
- **Full keys and threshold keys.** High availability does not depend on threshold signing, so the design carries over to post-quantum keys as currently specified. Threshold BLS will also ship for operators who want to use split key shares.
- **Any validator client.** Fully compatible with the Web3Signer API and every validator client that implements it.
- **We run it ourselves.** ChainSafe will run this signer in production for its own validator fleet.
- **A team that stays.** Built and maintained by the team that ships Lodestar under Apache-2.0.

Ask: **$50,000**. 30 days of live duties on Hoodi: **second week of January 2027**.

## Team and prior work

The Lodestar team at ChainSafe. We have built and maintained Lodestar, one of Ethereum's production consensus clients, through every fork since the beacon chain launched. We maintain the libraries this signer stands on: the consensus types, fork configuration, signing-root code, SSZ and the BLS bindings.

No release depends on one person. Releases go through the Lodestar release process: several maintainers can cut one, and each is reviewed, signed and reproducible. Fork support lands in the signer together with Lodestar upgrades, because both use the same battle-hardened code.

ChainSafe backs the project with infrastructure, security and operations staff, and is its first production user.

## Design

**Boundary.** The whole signer runs inside the TEE: TLS termination, request parsing, signing-root computation, the slashing-protection rules and the keys. Outside it and untrusted: the host and its operator at runtime, the network, the load balancer, launch flags, external callers connecting to the API, and the slashing store (see Rollback below).

**Platforms.**

| Platform | Where | Isolation |
| --- | --- | --- |
| AWS Nitro Enclaves | Cloud | Nitro hypervisor |
| AWS Nitro Sandboxes | Cloud | Nitro hypervisor |
| AWS EC2 with SEV-SNP | Cloud | Confidential VM |
| Azure confidential containers | Cloud | SEV-SNP |
| GCP Confidential Space | Cloud | TDX / SEV-SNP |
| AMD SEV-SNP, bare metal | On-prem | Confidential VM |
| Intel TDX, bare metal | On-prem | Confidential VM |

**Closed-source disclosure.** All code we write is open source. The platforms it runs on include vendor components that are not ours and are closed: CPU and platform firmware (AMD PSP, Intel TDX module, AWS Nitro hypervisor) and, in the cloud, the provider's attestation and key services.

**Keys.** Keys are generated or imported on a trusted machine and sealed into an encrypted bundle. On every platform, the bundle key is released only to a signer whose hardware attestation matches the published measurement. A new build is a new measurement and receives no keys until the operator approves it.

**Signing.** The signer parses each request and computes the signing root itself. Fork and domain come from the network configuration sealed in the bundle, never from the request.

**Slashing protection.** The rules run inside the boundary. The state lives in an external, highly available store, by design:

- All signers share one store, so any signer can take over from any other with no handover, and two signers can never approve conflicting messages.
- A signer holds no state of its own. Losing one loses nothing. Nitro Enclaves have no persistent storage at all.
- Every slashable signature is one strongly consistent compare-and-swap against the store, committed before the signature is created.
- Uncertainty of any kind is a refusal. The signature is always fail-safe.

**Rollback.** The store is outside the boundary, so the signer does not trust it to be current:

- Each signer keeps a floor per key and refuses to sign if the store ever shows less than it has already seen.
- At boot, each signer takes a floor from authenticated time: it signs no block at or before its boot slot and no attestation whose source is below its boot epoch. A restored database cannot reopen history.
- A far-future bound stops a forged request from locking a key or planting a surround vote.
- EIP-3076 import and export move validators in and out.

**Clock.** The host clock is untrusted. Time comes from a quorum of authenticated NTS sources, checked inside the boundary.

**Compatibility.** The signer is fully compatible with the Web3Signer API and works with every validator client that implements it.

**Modularity.** The platform-specific handling, signing and slashing-protection logic are all being built as libraries, so the same core can also serve small operators and solo stakers. Outside this proposal, we are expanding a separate project and re-architecting a validator client in the design phase. It will follow the same principles and run in a TEE as a single validator client instance, using the same core signing logic. Our goal is to help Lido support the community with a safe choice for everyone, at whatever scale they operate.

## Capacity

Design target: **10,000 validators per deployment**, about 313 attestations per slot. Without a TEE, one process signs about 3,400 requests per second. We will publish load-test results per platform, with proposals, aggregation and sync committee duties running.

## High availability and post-quantum

Most high-availability designs get safety from threshold BLS. Post-quantum signature schemes currently have no practical threshold construction. Research is still under way, and we want to be prepared for every outcome.

We designed for full-key high availability from first principles. N stateless signers hold the same keys, one high-availability store arbitrates every signature, and the signature scheme is not hard-coded to BLS. Institutions get the same availability on the day keys change.

Threshold BLS is also included with the MVP. Each signer holds one share inside its own TEE and applies slashing protection to it. A sidecar runs next to the validator client, serves the Web3Signer API, requests partial signatures and recombines them. The validator client needs no changes.

## RFP appendix

| # | Requirement | Lodestar Signer |
| --- | --- | --- |
| 1 | Open source | Apache-2.0 |
| 2 | Remote-signing API, 3+ CL clients | Fully compatible with the Web3Signer API and every validator client that implements it |
| 3 | Key never leaves in plaintext | Encrypted bundle, released only to an attested measurement. Recovery is the encrypted bundle on another device. |
| 4 | Signing root computed inside | Yes |
| 5 | No slashable message; survives clock change, restart and rollback | Rules inside the boundary; state in an external, highly available store shared by all signers and treated as untrusted. Committed before signing; per-key floor, boot floor from authenticated time, quorum clock. One shared store means duplicate signers cannot conflict. |
| 6 | Settings need explicit confirmation | Fee recipient, gas limit and the admin token are sealed in the encrypted bundle; changing any of them means a new bundle approved for release. Mismatched registrations are rejected. Exits need a separate admin bearer token that the validator client does not hold. |
| 7 | Signed, reproducible, pinned | Yes, with published measurements. |
| 8 | Threat model | Published with the first release. |

## Status

The proof of concept is built and extensively tested:

- Signer library, Web3Signer API, encrypted bundles, slashing protection with compare-and-swap, quorum clock on NTS
- AWS Nitro Enclaves platform with our own reproducible enclave kernel, verified on Intel, Graviton3 and Graviton4 hardware: attestation matches predicted measurements, and KMS releases keys to the approved image and refuses a changed one
- End-to-end validator duties on devnets
- High availability, with full simulation and adversarial testing

This week it goes live on Hoodi: full keys, high availability, on Nitro. Nitro is first because it is what ChainSafe runs in production. Threshold signing is under active development and will be in testing next week.

## Budget and milestones

**$50,000** on the RFP schedule.

| When | Milestone | Payment |
| --- | --- | --- |
| December 2026 | Approval. Live on Hoodi in high availability; threshold signing; SEV-SNP on Azure; first signed release. | $12,500 |
| First week of January 2027 | 30 days of live duties on Hoodi; appendix results published. | $25,000 |
| January 2027 | SEV-SNP and TDX on-prem, SEV-SNP on AWS, Nitro Sandboxes and GCP releases. | — |
| 2027, first three quarters | Maintenance. | $12,500 |

## Licence and maintenance

Apache-2.0. We commit to the RFP's 18 months of maintenance from first release, and we will maintain the signer beyond it as part of Lodestar. Maintenance covers forks, security fixes and a standing Hoodi deployment.

## Appendix: above and beyond

Included in the $50,000, beyond what the RFP asks:

- **Seven platforms.** Two on-prem and five cloud, where the RFP asks for one on-prem.
- **Full-key and threshold high availability.** Both in one signer, with post-quantum key compatibility.
- **Clone protection.** Every signer shares one slashing store, so a cloned signer cannot sign a conflicting message.
- **Production use.** ChainSafe runs the signer for its own validators, so every release is exercised before operators see it.

Not Included in the base proposal. These are scope adds that we are looking forward to including.

- **Audit.** We have a tentative commitment from an existing partner for analysis of the signer with Claude Mythos through Project Glasswing.
- **Formal verification.** Our mid-term goal is to formally model the slashing-protection rules and the compare-and-swap protocol, and to check that no interleaving of signers, restarts and rollbacks produces a slashable signature. We plan to write that code in Lean and run the verified code directly through a C ABI import using zapi, our Zig N-API library.
