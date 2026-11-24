# Single file signer: live AWS run, 2026-11-24

The first deployment and all nine API checks passed on a real AL2023 Arm64 `t4g.micro`
in `lodestar-stage`, `us-east-2`. Terraform created the deployment, Ansible configured it over
SSM and pulled the pinned image using the instance role, and the simulation client called the
public HTTPS endpoint with certificate validation enabled. This is a non-TEE test with one
fresh, unregistered Hoodi validator key. No signatures were broadcast.

| Input | Revision or configuration |
| --- | --- |
| Main used for rebase | `7497d51b351e5f42762ca625468446dc6037af20` |
| Application image source | `70589d27ad9e396a071f50728af32c9f1cf6c0bb` |
| Image digest | `sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c` |
| Simulation source at run start | `9cbe03d` (application source unchanged since image build) |
| Terraform / AWS provider | `1.13.5` / `6.73.0` |
| Controller | macOS Arm64, Node `24.22.1`, Python `3.11.4`, Ansible Core `2.19.7` |
| Host | 2 vCPUs, 1 GiB instance RAM, encrypted 8 GiB root and 1 GiB data disks |

The captured API output is in [api.txt](./api.txt). It covers TLS trust and hostname checks,
plaintext refusal, bearer authentication, key listing, malformed inputs, signing/admin separation,
block/attestation/RANDAO BLS verification, retries, and double-sign/double-vote/surround-vote refusal.
[host.json](./host.json) records the initial instance, mounted volume, image and source revision.
Host assertions also confirmed the non-root, read-only container, dropped capabilities,
`no-new-privileges`, active/enabled systemd service and absence of a metrics listener.

The controller required a Python 3.11 virtual environment with the Ansible dependencies and
`OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES` on macOS. The deployment documentation includes these
requirements. The image build used the official Node image mirror in public ECR after Docker Hub
was unreachable. Initial application deployment finished with zero failed/unreachable tasks.

Host lifecycle, performance and teardown results will be added after their checks finish.
The permanent creation/deletion record is [RESOURCE-LOG.md](../../../../../../infrastructure/aws/RESOURCE-LOG.md).
