# Prompt for the application integration branch

Copy the following into a separate coding-agent session:

---

Work in `/Users/matthewkeil/dev/chainsafe/high-availability-validator`. Create a fresh worktree and
branch from local `main`, named `feat/signer-nitro-postgres`. Keep all application work there. Another
session owns `feat/aws-terraform` and `.worktrees/aws-terraform`; read its deployment contract as
needed, but do not modify its files or switch its branch. Follow AGENTS.md, use focused incremental
Conventional Commits, and never merge a GitHub PR. Push your branch and open a separate PR when done.

Implement the missing application integration for a single-host AWS test: PostgreSQL on the parent
EC2 host, and the actual remote signer inside a Nitro Enclave on that same host. The infrastructure
branch handles Terraform and manually invoked Ansible bootstrap. Keep this branch focused on the
application, its build artifacts, and integration tests; describe required infrastructure changes
as an explicit handoff rather than modifying `infrastructure/`.

First inspect the current code and specifications; do not assume the integrations already exist:

- `packages/remote-signer/src/node/stores.ts` currently supports memory/file only, although PostgreSQL
  slashing/history backends exist in `packages/signer`.
- `packages/remote-signer/src/node/signerNode.ts` rejects Nitro and uses `SystemClock` only for a
  trusted non-TEE host. `packages/clock` contains quorum-clock logic; inspect its current adapters
  and the qualified clock requirements before choosing the enclave clock integration.
- Inspect `packages/remote-signer/src/platform/`, `src/bundle/`, `bindings/`, and `packages-zig/` for
  existing transport, NSM attestation, and encrypted-bundle building blocks.
- Read `specs/remote-signer/03-slashing-store.md`, `03c-signing-history.md`,
  `03d-storage-considerations.md`, `04-secrets.md`, `05a-tee-aws.md`, `06-cli-api.md`, `08-clock.md`,
  `09-implementation.md`, and `11-secrity-procedures.md`. Check local main for newer work before
  duplicating it. Use current official AWS documentation for Nitro/KMS behavior.

Required outcomes:

1. Wire PostgreSQL into the application configuration, schema initialization, store lifecycle,
   shutdown, and failure handling. Reuse the existing store interfaces and backends. Verify durable
   slashing decisions, including the documented identical-request retry issue. Reject conflicting
   requests and avoid creating a fresh signing history for existing validator keys.
2. Implement Nitro transport and attestation using the native bindings. Provide the minimum parent
   forwarder needed for the signer API and outbound database/KMS/time traffic. TLS terminates inside
   the enclave; the parent must not receive application secrets or decrypted application payloads.
3. Implement attestation-bound KMS release for encrypted bundles. Bind release to the approved EIF
   measurements and deployment configuration. Use recipient-encrypted responses inside the enclave;
   do not substitute host-side decryption or passphrase release for Nitro. Never claim that shared
   parent-instance credentials alone establish enclave-only access.
4. Keep validator keys and the signer database password inside the enclave. Apply the specified
   authenticated encryption to protected database data; distinguish metadata/availability/rollback
   limitations from confidentiality. Do not imply encryption prevents a database administrator from
   modifying or restoring stale state. Admin-only SQL bootstrap may receive a SCRAM verifier, never
   the signer's plaintext application password.
5. Integrate the specified authenticated clock and fail closed when time confidence is unavailable.
   Do not bypass the existing Nitro clock rejection by trusting the parent clock or inventing a
   constant/mock production clock. Identify and implement missing adapters and qualification steps.
6. Build reproducible Linux Arm64 parent and EIF artifacts. The host contract is AL2023 on an
   On-Demand `m7g.xlarge` with two vCPUs and 4096 MiB reserved for the enclave. Specify immutable
   artifact identifiers, digest/measurement output, launch arguments, required ports/vsock CIDs,
   health/readiness checks, runtime inputs, IAM actions/resources/conditions, and graceful stop order.
   Resolve application/Patroni port conflicts explicitly. The infrastructure currently installs
   PostgreSQL 17, Patroni 4.1.5, etcd 3.6.16, and Nitro CLI; it does not launch an EIF or forwarder.
7. Preserve the agreed role split: secrets uploader approves measurements and publishes encrypted
   application secrets; admin performs the initial deployment; DevOps performs later approved
   upgrades. Do not grant DevOps unrestricted KMS policy changes or arbitrary host execution.
8. Add meaningful Linux integration tests with disposable test keys and real PostgreSQL. Cover
   restart persistence, conflicting signatures, connection/auth/TLS failures, wrong measurements,
   failed key release, time failures, and secret/log leakage. Use explicit mocks only at unavoidable
   Nitro/AWS boundaries; distinguish mocked checks from actual enclave evidence. Provide a manual
   AWS end-to-end test procedure with the expected results and cleanup steps. Do not deploy paid
   resources or use real validator keys without separate instructions.

The first deployment is intentionally one host and non-HA. Do not add HA deployment composition,
backup/restore, new clouds, optional readers, or a matrix of interchangeable deployment modes.
Do not replace the real signer with a health-check stub. Keep progress notes candid about any
remaining integration or hardware-validation gaps. Update the implementation-status documentation
to reflect what works. Run package checks and all AGENTS.md-required Linux/native checks for changed
Zig or bindings, and include the results and deployment contract in the PR.
