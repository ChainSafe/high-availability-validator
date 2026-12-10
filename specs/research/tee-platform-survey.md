# TEE Platform Survey

Research for the remote signer. Which TEE platforms exist, where they can be rented or bought, and in what order to build for them so each step reaches the largest share of validator operators.

Checked 2026-12-02. Every claim cites a source in [Sources](#sources) (`[S#]`). **Unverified** = not confirmed from a primary source this session; each has an entry in [Open items](#open-items). Rank is a judgment from the data in [Audience](#audience), not a measured quantity.

## Ranked platforms

Most common first, weighted for staking operators: cloud reach, then bare-metal and on-prem reach.

| # | Platform | Type | Cloud reach | Bare metal / on-prem reach | Attestation root | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | AWS Nitro (Enclaves, Sandboxes, NitroTPM) | Provider hypervisor isolation | AWS only, all regions, Intel / AMD / Graviton [S1][S7] | None | AWS Nitro PKI [S2] | GA. Enclaves is the current implementation. |
| 2 | AMD SEV-SNP | Confidential VM | AWS (2 regions shared, any region on Dedicated Hosts) [S5], GCP (N2D, 4 regions) [S11], Azure [S19], OCI [S30], IONOS [S31] | EPYC 7003 and later [S40]. Advertised by Latitude, Scaleway; OVH alpha [S32][S33][S34] | AMD KDS (VCEK / VLEK) [S6] | GA. Widest reach of any single technology. |
| 3 | Intel TDX | Confidential VM | GCP (C3 ~10 regions, C4) [S11], Azure (5 regions) [S22], IBM (3 regions) [S35], Alibaba (4 regions) [S36]. None documented on AWS [S8] | Xeon 4th gen (select), 5th gen, Xeon 6 [S43]. OVH alpha [S34] | Intel PCS / DCAP; needs SGX quoting enclave on the host [S44] | GA. Host KVM upstream since Linux 6.16 [S45]. |
| 4 | Intel SGX | Process enclave | Azure (DCsv3, closed to new subscriptions, retires 2029-10-31) [S25], IBM [S35], Alibaba [S37]. None documented on AWS or GCP [S8][S10] | Xeon Scalable 3rd gen and later, Xeon E [S46]. OVH, phoenixNAP, Cherry Servers [S38][S39][S47] | Intel PCS / DCAP [S46] | Declining. Intel: "unable to determine future support" on Xeon Scalable [S48]. |
| 5 | IBM Secure Execution | Confidential VM (s390x) | IBM Cloud offering closed to new instances 2026-02-28 [S49] | IBM z15 / LinuxONE III and later [S50] | IBM host key documents [S50] | Niche. |
| 6 | Hygon CSV | Confidential VM | Alibaba g7h only [S51] | Hygon CPUs (China) | Hygon PSP [S51] | Niche. |
| 7 | Arm CCA | Confidential VM (Realm) | None found [S8][S10] | No server silicon confirmed. **Unverified** (O1) | — | Linux KVM host support not merged [S52]. |
| 8 | RISC-V CoVE / Keystone | — | None | None | — | CoVE not ratified; Keystone archived [S53]. |

Why this order:

- Nitro first: AWS is the largest single cloud for Ethereum nodes [S54] and the only platform with native attestation-bound KMS in every region.
- SEV-SNP second: the only technology on all three hyperscalers and on the EPYC bare metal that Hetzner, OVH and Latitude sell [S55]. One verifier (AMD KDS chain) covers every row.
- TDX third: larger on-prem installed base than AMD (Intel holds roughly two thirds of x86 server units [S56]) but absent from AWS and from most staking-host catalogs.
- SGX fourth: most prior art in crypto custody, but Azure is retiring it and Intel gives no roadmap.

## Cloud offerings

How each platform is consumed per provider. "Pins our image" = a first-party policy can name our measured image.

| Provider (node share [S54]) | Offering | Tech | Regions | Evidence a verifier gets | Native key release | Pins our image | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AWS (13.1%) | Nitro Enclaves | Nitro | All [S1] | COSE document, PCR0–8 [S2][S3] | AWS KMS `kms:RecipientAttestation:*` [S4] | Yes (PCR0–2) | vsock only, no persistent storage, no extra charge [S1] |
| AWS | Nitro Sandboxes | Nitro + Firecracker | **Unverified** (O2) | Same format and root; PCR0–6, 16–31 [S9] | AWS KMS, same keys [S9] | Yes (PCR0) | Own network stack and block devices; runs unmodified apps; parent can read disks [S7] |
| AWS | EC2 instance attestation (NitroTPM + Attestable AMI) | Nitro + vTPM | All commercial [S57] | Same format and root; `nitrotpm_pcrs` [S58] | AWS KMS `NitroTPMPCR<N>` [S59] | Yes (PCR4 + PCR12) | No isolation from own instance admin beyond AMI design; read-only root [S60] |
| AWS | EC2 SEV-SNP | SEV-SNP (Milan) | Ohio, Ireland shared; all commercial on Dedicated Hosts [S5] | Raw SNP report, VLEK or VCEK [S6] | None [S4] | Firmware only. **Unverified** beyond that (O3) | m6a / c6a / r6a; +10% shared tenancy [S5] |
| AWS | EKS / ECS confidential pods and tasks | Nitro Sandboxes | All commercial (EKS) [S61] | Nitro document, policy in PCR17 [S61] | AWS KMS [S61] | Via Cedar policy | AWS owns the guest image [S61] |
| Google (4.5%) | Confidential Space | SEV or TDX + hardened COS | Follows Confidential VM [S12] | Google-signed OIDC / PKI token; not the raw quote [S13] | Cloud KMS via workload identity pool [S14] | Yes (`image_digest`) | tmpfs only; STABLE image policy forces redeploy within ~6 months [S15] |
| Google | Confidential VM TDX | TDX | C3: ~10 regions [S11] | Raw quote; Google-signed firmware endorsement [S16][S17] | None for raw quote | Firmware in MRTD; rest in RTMRs [S16] | No live migration [S11] |
| Google | Confidential VM SEV-SNP | SEV-SNP (Milan) | 4 regions, N2D only [S11] | Raw report [S16] | None; Google Cloud Attestation does not support SNP [S18] | Firmware only [S17] | No live migration [S11] |
| Google | Confidential VM SEV | SEV | Widest [S11] | Google software vTPM quote only [S16] | Via Google Cloud Attestation [S18] | No | Provider in the attestation path |
| Google | Confidential GKE Nodes | SEV / SNP / TDX | As above [S62] | Per node, not per pod [S62] | — | No | — |
| Azure (share not broken out) | Confidential containers on ACI | SEV-SNP | **Unverified** (O4) | Raw SNP report or MAA token [S20] | Key Vault Premium / Managed HSM Secure Key Release [S21] | Yes (CCE policy hash in `HOST_DATA`) [S21] | Max 31 vCPU; x64 only [S63] |
| Azure | Confidential VM SEV-SNP | SEV-SNP | "Select regions" [S19] | Report pre-generated at boot, covers Microsoft paravisor + UEFI; our OS only in vTPM PCRs [S23][S24] | Secure Key Release on MAA claims [S21] | Only through PCR claims [S24] | Microsoft paravisor is in the TCB [S64] |
| Azure | Confidential VM TDX | TDX | 5 regions [S22] | As above | As above | As above | DCesv6; clock drift issue noted [S65] |
| Azure | SGX VMs (DCsv3) | SGX | No new regions [S25] | DCAP quote via MAA [S20] | Secure Key Release on `mrenclave` / `mrsigner` [S21] | Yes | Retires 2029-10-31 [S25] |
| Azure | AKS confidential containers (Kata) | SEV-SNP | — | — | — | — | Required VM sizes retired 2026-09-01 [S26] |
| Oracle | Confidential VM / bare metal | SEV (E3, E4), SEV-SNP (E5, E6) | — | Raw report | None; "bring your own attestation service" [S30] | — | — |
| IBM | VPC confidential profiles | TDX, SGX | Dallas, Washington DC, Frankfurt [S35] | DCAP quote | None | — | — |
| Alibaba | ECS g8i / g9i and others | TDX, SGX, CSV | Beijing, Hangzhou, Hong Kong, Singapore [S36] | DCAP via Alibaba PCCS [S36] | None | — | — |
| IONOS | Confidential VM | SEV-SNP | Frankfurt [S31] | Raw report | None | — | — |

## Bare-metal hosts

The hosts staking operators rent. "Documented" = the provider says so. "Capable only" = the CPU may support it and the provider says nothing.

| Host (node share [S54]) | SEV-SNP | TDX | SGX | Notes |
| --- | --- | --- | --- | --- |
| Hetzner (12.4%) | Capable only. **Unverified** (O5) | Capable only | Capable only | No TEE documentation found. AX line is Ryzen and EPYC [S55]. |
| OVH (10.7%) | Alpha (OCCAM, EPYC 9004 / 9005) [S34] | Alpha (Xeon 6, 5th gen) [S34] | Documented [S38] | OCCAM is a provider attestation service: EU only, no SLA, no GA date [S34]. |
| Latitude.sh (1.9% by ASN) | Documented on EPYC 9xx4 plans [S32] | — | — | No provider attestation service [S32]. |
| Scaleway | Documented on new AMD Elastic Metal [S33] | — | — | BIOS locked to Scaleway's settings [S33]. |
| phoenixNAP | — | Portal filter only. **Unverified** | Documented [S39] | — |
| Cherry Servers | — | — | Documented, on request [S47] | — |
| Vultr, Leaseweb, DigitalOcean, Linode | No documentation found | | | **Unverified** absence (O6). |
| Equinix Metal | — | — | — | Equinix announced the service ends June 2026 [S66]. |

Consumer and entry-server CPUs common in cheap dedicated tiers (Ryzen, Core) have no SEV-SNP, TDX or SGX [S67][S68]. EPYC 4004 / 4005 support is contradictory in AMD's own pages. **Unverified** (O7).

## Capability matrix

The four candidate requirements. All are kept in for now.

| Platform | Remote attestation | Attestation-bound KMS | Operator outside the TCB | Sealing to the measurement |
| --- | --- | --- | --- | --- |
| Nitro Enclaves | Yes [S2] | AWS KMS, native [S4] | Parent instance excluded. AWS hypervisor is trusted [S2] | None [S1] |
| NitroTPM attestation | Yes [S58] | AWS KMS, native [S59] | Hypervisor trusted; own admin excluded only by AMI design [S60] | vTPM PCR sealing [S69] |
| SEV-SNP, raw | Yes, verifiable offline with cached certs [S41] | None native on AWS, GCP, OCI. Self-hosted broker (Trustee) [S70] | Hypervisor excluded by design [S40]. Provider firmware is measured, not ours [S17] | Derived keys (`MSG_KEY_REQ`) can mix in the measurement [S42] |
| SEV-SNP, Azure ACI | Yes [S20] | Key Vault / Managed HSM [S21] | Microsoft utility VM is part of the attested TCB (`x-ms-compliance-status: azure-compliant-uvm`) [S21] | Not documented |
| TDX, raw | Yes; PCCS has an offline mode [S44] | None native. Intel Trust Authority or self-hosted broker [S44] | Hypervisor excluded by design [S10] | None native [S71] |
| GCP Confidential Space | Google-signed token [S13] | Cloud KMS through IAM [S14] | Workload operator excluded [S12]. Google's verifier is trusted | None; tmpfs only [S15] |
| Azure confidential VM | MAA token; raw report covers paravisor only [S23] | Key Vault / Managed HSM [S21] | Microsoft paravisor in the TCB [S64] | vTPM sealing [S65] |
| SGX | Yes (DCAP) [S46] | Azure Secure Key Release only [S21] | Host OS and hypervisor excluded [S83] | Seal keys by `MRENCLAVE` / `MRSIGNER` [S72] |

No platform documents rollback-protected storage or a monotonic counter usable for anti-slashing state.

## Physical access

Matters for on-prem and rented bare metal, where the operator or host can touch the machine.

| Attack | Breaks | Cost | Vendor position |
| --- | --- | --- | --- |
| Battering RAM (2025) | SGX, SEV-SNP on DDR4; replays SNP launch measurement | ~$50 | Out of scope [S73] |
| WireTap (2025) | SGX on DDR4; extracted quoting key, forged quotes | < $1,000 | Out of scope [S74] |
| TEE.fail (2025) | SGX, TDX, SEV-SNP on DDR5; forged SGX and TDX quotes | < $1,000 | Out of scope; AMD plans no mitigation [S75][S76] |
| DDRop (2026) | TDX, SGX, SEV-SNP on DDR5; forged TDX measurement | $159 | Out of scope [S77] |

Intel and AMD both state that physical interposer attacks are outside the threat model of SGX, TDX and SEV-SNP [S76][S78]. Attestation proves a genuine CPU and the measured software. It does not prove who has physical custody of the machine.

## Audience

| Measure | Value | Source |
| --- | --- | --- |
| Consensus nodes by host, 2026-12-01 | Non-cloud 35.4%, AWS 13.1%, Hetzner 12.4%, OVH 10.7%, Google 4.5%, other cloud 24.1% | [S54] reachable nodes, not stake |
| Lido Curated module, Q2 2026 | Dedicated + on-prem + colo host 55.88% of validators | [S79] self-reported |
| Lido Curated module, Q4 2025 | Public cloud 47.7%; AWS is 34% of the public-cloud validators | [S80] |
| x86 server units, Q3 2026 | AMD 35.5% | [S56] Mercury, via press |
| Existing TEE use in crypto | Nitro: Turnkey, Chainlink. SGX: Puffer Secure-Signer, Fireblocks, Fortanix. TDX: Flashbots, Phala dstack, Oasis. SNP: Anjuna, dstack | [S81] |
| Validator signers with TEE support | Web3Signer: none. Dirk: none | [S82] |

## Open items

| # | Item | How to close |
| --- | --- | --- |
| O1 | Any purchasable Arm server silicon with usable RME | Vendor datasheets; revisit when KVM host support merges |
| O2 | Nitro Sandboxes: launch date, GA wording, region list on plain EC2 | AWS blog post would not load; check `describe-instance-types` once the AWS connection works |
| O3 | AWS SEV-SNP: is anything beyond firmware in the launch measurement; is the Nitro hypervisor outside the TCB | AWS docs do not say; test with `sev-snp-measure` on m6a |
| O4 | Azure confidential ACI regions and price | Azure portal or `az` |
| O5 | Hetzner: can SEV-SNP, TDX or SGX be enabled on AX / EX servers | Support ticket or a test server |
| O6 | Vultr, Leaseweb, DigitalOcean, Linode: any TEE | Support tickets |
| O7 | EPYC 4004 / 4005 SEV-SNP: Infinity Guard table omits it, AMD-SB-3048 lists it as affected | Test on an OVH Advance server |
| O8 | TDX sealing key (`TDG.MR.KEY.GET`) in TDX 2.0 | Intel TDX module spec |
| O9 | Azure share of Ethereum nodes | ProbeLab does not break it out |
| O10 | Azure DCasv6 GA status; whether writing vTPM NV index `0x01400002` refreshes the hardware report | Microsoft pages conflict; test on a VM |
| O11 | GCP SEV-SNP on C3D / C4D | Docs variants conflict; `gcloud compute machine-types` |
| O12 | Price uplift on GCP and Azure confidential VMs | Pricing calculators |

## Sources

- [S1] AWS, "What is Nitro Enclaves" — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html
- [S2] AWS, "Verifying the root of trust" — https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html
- [S3] AWS, "Cryptographic attestation" (Enclaves) — https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html
- [S4] AWS KMS, "Cryptographic attestation support" — https://docs.aws.amazon.com/kms/latest/developerguide/cryptographic-attestation.html
- [S5] AWS, "AMD SEV-SNP for Amazon EC2 instances" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/sev-snp.html
- [S6] AWS, "Attest an EC2 instance with AMD SEV-SNP" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/snp-attestation.html
- [S7] AWS, "Amazon EC2 Nitro Sandboxes" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nitro-sandboxes.html
- [S8] AWS EC2 API, `ProcessorInfo` (supported features: `amd-sev-snp`, `nested-virtualization` only) — https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_ProcessorInfo.html
- [S9] AWS, "Nitro Sandboxes attestation" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitro-sandboxes-attestation.html
- [S10] Google, "Confidential VM overview" — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/confidential-vm-overview
- [S11] Google, "Supported configurations" — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/supported-configurations
- [S12] Google, "Confidential Space overview" — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-overview
- [S13] Google, "Attestation token claims" — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/token-claims
- [S14] Google, "Create and grant access to confidential resources" — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-grant-access-confidential-resources
- [S15] Google, "Confidential Space images" — https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-images
- [S16] Google, "Confidential VM attestation" — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/attestation
- [S17] Google, "Verify firmware" — https://docs.cloud.google.com/confidential-computing/confidential-vm/docs/verify-firmware
- [S18] Google, "Google Cloud Attestation" — https://docs.cloud.google.com/confidential-computing/docs/attestation
- [S19] Microsoft, "Confidential VM options" — https://learn.microsoft.com/en-us/azure/confidential-computing/virtual-machine-options
- [S20] Microsoft, "Azure Attestation overview" — https://learn.microsoft.com/en-us/azure/attestation/overview
- [S21] Microsoft, "Secure Key Release policy examples" — https://learn.microsoft.com/en-us/azure/confidential-computing/skr-policy-examples
- [S22] Microsoft, "General availability of Azure Intel TDX confidential VMs" — https://techcommunity.microsoft.com/t5/azure-confidential-computing/announcing-general-availability-of-azure-intel-tdx-confidential/ba-p/4495693
- [S23] Azure, "CVM guest attestation" — https://raw.githubusercontent.com/Azure/confidential-computing-cvm-guest-attestation/main/cvm-guest-attestation.md
- [S24] Microsoft, "Guest attestation design" — https://learn.microsoft.com/en-us/azure/confidential-computing/guest-attestation-confidential-virtual-machines-design
- [S25] Microsoft, "DCsv3 series retirement" — https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/retirement/dcsv3-series-retirement
- [S26] Microsoft, "DC/EC cc v5 series retirement" — https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/lifecycle/retirement/dcccv5-series-retirement
- [S30] Oracle, "Confidential computing" — https://docs.oracle.com/iaas/Content/Compute/References/confidential_compute.htm
- [S31] IONOS, "Confidential computing VM" — https://docs.ionos.com/cloud/compute-services/compute-engine/confidential-computing-vm.md
- [S32] Latitude.sh, "Confidential compute" — https://www.latitude.sh/solutions/confidential-compute
- [S33] Scaleway, "Elastic Metal security features" — https://raw.githubusercontent.com/scaleway/docs-content/main/pages/elastic-metal/reference-content/elastic-metal-security-features.mdx
- [S34] OVHcloud roadmap, OCCAM — https://github.com/ovh/infrastructure-roadmap/issues/556
- [S35] IBM, "Confidential computing with SGX / TDX for VPC" — https://raw.githubusercontent.com/ibm-cloud-docs/vpc/master/about-sgx-confidential-computing.md
- [S36] Alibaba, "Build a TDX confidential computing environment" — https://www.alibabacloud.com/help/en/elastic-compute-service/latest/build-a-tdx-confidential-computing-environment
- [S37] Alibaba, "Overview of security capabilities" — https://www.alibabacloud.com/help/en/ecs/user-guide/overview-of-security-capability
- [S38] OVHcloud, "Enable and use Intel SGX" — https://docs.ovhcloud.com/en/guides/bare-metal-cloud/dedicated-servers/sgx-enable-and-use
- [S39] phoenixNAP, "Intel SGX" — https://phoenixnap.com/kb/intel-sgx
- [S40] AMD, "SEV developer page" — https://www.amd.com/en/developer/sev.html
- [S41] virtee, `snpguest` — https://github.com/virtee/snpguest
- [S42] Linux kernel, "SEV guest API" — https://docs.kernel.org/virt/coco/sev-guest.html
- [S43] Canonical, `tdx` — https://github.com/canonical/tdx
- [S44] Intel, "TDX enabling guide" — https://cc-enabling.trustedservices.intel.com/intel-tdx-enabling-guide/print_page/
- [S45] Kernel Newbies, Linux 6.16 — https://kernelnewbies.org/Linux_6.16
- [S46] Intel, "Processors supporting SGX" — https://www.intel.com/content/www/us/en/architecture-and-technology/software-guard-extensions-processors.html
- [S47] Cherry Servers, "Intel SGX support" — https://www.cherryservers.com/knowledge/docs/compute/intel-sgx-support
- [S48] Intel support article 000089326 — https://www.intel.com/content/www/us/en/support/articles/000089326/software/intel-security-products.html
- [S49] IBM, "Confidential computing for VPC" — https://raw.githubusercontent.com/ibm-cloud-docs/vpc/master/about-confidential-computing.md
- [S50] IBM, "Secure Execution introduction" — https://www.ibm.com/docs/en/linuxonibm/lxse/lxse_c_intro.html
- [S51] Alibaba, "Build a CSV encrypted computing environment" — https://help.aliyun.com/en/ecs/user-guide/build-csv-encrypted-computing-environment
- [S52] Arm CCA KVM host series v16, status — https://ratatoskr.run/kvmarm/2026/08/17358059/t
- [S53] RISC-V AP-TEE (CoVE) — https://github.com/riscv-non-isa/riscv-ap-tee ; Keystone — https://github.com/keystone-enclave/keystone
- [S54] ProbeLab, Ethereum topology — https://probelab.io/ethereum/topology/
- [S55] Hetzner AX line — https://docs.hetzner.com/robot/dedicated-server/server-lines/ax-server ; OVH prices — https://us.ovhcloud.com/bare-metal/prices/ ; Latitude pricing — https://www.latitude.sh/pricing
- [S56] Mercury Research Q3 2026, via HWBusters — https://hwbusters.com/news/intel-takes-back-five-points-of-desktop-cpu-share-in-q3-as-amd-slips-below-30/
- [S57] AWS, "EC2 instance attestation" announcement, 2025-09-23 — https://aws.amazon.com/about-aws/whats-new/2025/09/aws-announces-ec2-instance-attestation
- [S58] AWS, "NitroTPM attestation document content" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitrotpm-attestation-document-content.html
- [S59] AWS KMS, "Condition keys for NitroTPM" — https://docs.aws.amazon.com/kms/latest/developerguide/conditions-nitro-tpm.html
- [S60] AWS, "Attestable AMIs" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/attestable-ami.html
- [S61] AWS EKS, "Sandboxing" — https://docs.aws.amazon.com/eks/latest/userguide/sandboxing.html
- [S62] Google, "Confidential GKE Nodes" — https://docs.cloud.google.com/kubernetes-engine/docs/how-to/confidential-gke-nodes
- [S63] Microsoft, "Confidential containers on ACI" — https://learn.microsoft.com/en-us/azure/container-instances/container-instances-confidential-overview
- [S64] Microsoft, "OpenHCL: the new open source paravisor" — https://techcommunity.microsoft.com/blog/windowsosplatform/openhcl-the-new-open-source-paravisor/4273172
- [S65] Microsoft, "Confidential VM FAQ" — https://learn.microsoft.com/en-us/azure/confidential-computing/confidential-vm-faq
- [S66] The Register, "Equinix ends Metal" — https://www.theregister.com/2024/11/18/equinix_ends_metal_iaas/
- [S67] AMD, Ryzen 9 9950X — https://www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-9-9950x.html
- [S68] Intel ARK, Core i5-13500 — https://www.intel.com/content/www/us/en/products/sku/230580/intel-core-i513500-processor-24m-cache-up-to-4-80-ghz/specifications.html
- [S69] AWS, "NitroTPM" — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitrotpm.html
- [S70] Confidential Containers, Trustee — https://github.com/confidential-containers/trustee
- [S71] Flashbots, "Loose SEAL" — https://collective.flashbots.net/t/loose-seal-enabling-crash-tolerant-tdx-applications-by-utilizing-sgx-sealing-provider-sidecar/4243
- [S72] Intel, "Introduction to SGX sealing" — https://www.intel.com/content/www/us/en/developer/articles/technical/introduction-to-intel-sgx-sealing.html
- [S73] Battering RAM — https://batteringram.eu/
- [S74] WireTap — https://wiretap.fail/
- [S75] TEE.fail — https://tee.fail/
- [S76] Intel security announcement 2025-10-28-001 — https://www.intel.com/content/www/us/en/security-center/announcement/intel-security-announcement-2025-10-28-001.html
- [S77] DDRop — https://ddropattack.eu/
- [S78] AMD-SB-3048 — https://www.amd.com/en/resources/product-security/bulletin/amd-sb-3048.html
- [S79] Lido, validator set updates, August 2026 — https://operatorportal.lido.fi/validator-set-updates/august-validator-set-updates-2
- [S80] Lido, "Validator and Node Operator Metrics Q4 2025" — https://blog.lido.fi/lido-validator-and-node-operator-metrics-q4-2025/
- [S81] Turnkey — https://docs.turnkey.com/security/secure-enclaves ; Chainlink — https://aws.amazon.com/solutions/case-studies/chainlink-nitro-enclaves/ ; Puffer — https://github.com/PufferFinance/secure-signer/ ; Fireblocks — https://developers.fireblocks.com/docs/intel-sgx-api-co-signer.md ; Fortanix — https://support.fortanix.com/docs/fortanix-data-security-manager-fx2200-hardware-guide ; BuilderNet — https://buildernet.org/docs/verifiable-system-integrity ; dstack — https://github.com/Dstack-TEE/dstack ; Oasis — https://docs.oasis.io/node/run-your-node/prerequisites/set-up-tee/ ; Anjuna — https://docs.anjuna.io/latest/release-notes/comp_matrices.html
- [S82] Web3Signer key storage — https://docs.web3signer.consensys.com/how-to/store-keys ; Dirk — https://github.com/attestantio/dirk
- [S83] Linux kernel, "Software Guard eXtensions (SGX)" — https://docs.kernel.org/arch/x86/sgx.html
