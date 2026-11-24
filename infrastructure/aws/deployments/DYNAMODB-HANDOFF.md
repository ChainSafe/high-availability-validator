# Application branch handoff

Copy this prompt to the application instance:

> Work on a separate branch/worktree. Wire the existing DynamoDB slashing/history stores into
> remote-signer bundle/CLI configuration and the Nitro runtime. Infra supplies separate regional
> tables with string `pk`/`sk` keys in us-east-2; preserve strong reads and conditional writes.
> Keep database credentials inside the encrypted bundle, following D4/Q8; parent-role credentials
> are only for boot-time KMS and bundle retrieval. Use AWS HTTPS through the enclave transport. TLS and
> bearer verification must run inside the enclave, reached through an opaque parent listener on
> TCP 9000. Keep unauthenticated `/upcheck` (200 ready, 503 otherwise), TLS 1.2 compatibility, and
> graceful shutdown. Deliver pinned Linux Arm64 parent/EIF artifacts, measurements, launch/stop
> instructions, and tests for concurrent replicas, restarts, dependency failures and auth. Include
> attested key release and application-level storage encryption/integrity; do not expose plaintext
> keys or TLS private keys on the parent. Reuse the existing forwarder/credential work as needed.
> Leave Terraform and infrastructure Ansible changes on feat/aws-terraform; document interface
> differences for alignment. Do not merge PRs.

## Infrastructure contract (version 1)

`terraform output -json application_config` is non-secret, not itself a signer bundle:

```json
{
  "schema_version": 1,
  "deployment_kind": "ha-dynamodb-signer",
  "region": "us-east-2",
  "tee": "nitro",
  "api_port": 9000,
  "tls_required": true,
  "bearer_auth_required": true,
  "store": {
    "type": "dynamodb",
    "slashing_table": "test-ha-dynamodb-slashing",
    "history_table": "test-ha-dynamodb-history"
  }
}
```

The single recipe uses the same contract with one parent. Both use 2 enclave vCPUs and 4096 MiB
on each four-vCPU AL2023 Arm64 host. All replicas share validator membership and store identity;
history writers must not overwrite each other's segments. Infra IAM grants GetItem/PutItem on
slashing; GetItem/PutItem/Query/DeleteItem on history. No create-table, scan, slashing-delete,
replication or KMS key-release permissions. Declare any additional required actions explicitly.
The current Terraform table permissions belong to the parent role. This differs from the current
[bundle credential contract](../../../specs/remote-signer/04-secrets.md): database credentials are
bundle-only, with static store-only IAM credentials accepted for now (Q8). Align the table principal
and bundle provisioning before the Nitro deployment; do not silently reuse the parent role for
database access. Static credentials need an explicit rotation procedure (new bundle and restart).
If temporary database credentials are introduced later, they need a separately designed refresh
path and live expiry tests.

The existing launch credentials are used only at boot for KMS and bundle retrieval; their expiry
does not itself require a running signer to refresh them. A new launch fetches new credentials.
IMDSv2 requires hop limit 1: the parent reads credentials, with no metadata route into the enclave.
Egress allows TCP 443, NTS-KE TCP 4460, NTP UDP 123.

Return an artifact manifest with source commit, SHA-256/OCI digests, EIF measurements, exact
entrypoints, public bundle locations, clock/forwarder allowlist needs, and SIGTERM/stop behavior.
Use a trusted test CA/certificate whose SAN covers Terraform's endpoint host (IP for one signer,
NLB DNS name for HA); clients must verify it. Host and load balancer must never terminate TLS.
Do not require PROXY protocol: it is disabled. Keep metrics unexposed. Health responses must not
include key material, tokens, database state, or internal credentials. `/healthcheck` is currently
public and should be reviewed for metadata exposure before production.

Storage encryption must authenticate records and fail closed for malformed, stale or ambiguous
state. Do not claim that encryption alone prevents rollback by an operator with database access.
That threat and the complete two-person update model need alignment before production. These
recipes deliberately defer backup/restore and production private networking.

## Application integration findings, 2026-11-24

Read-only review of `feat/dynamodb-store` at `b19c03e` found the following differences. These
changes are not yet part of the rebased infrastructure branch's application build:

- The bundle uses `region`, `slashingTable`, `historyTable` and explicit `credentials` inside
  `store`. Translate Terraform's non-secret `slashing_table`/`history_table` outputs when preparing
  the bundle; never put its credential values into Terraform output or state.
- Startup calls `DescribeTable` for both tables. The existing infrastructure grants omit this
  action. Align the store principal's policy with `remote-signer dynamodb policy-json` when the
  application changes are integrated. This does not justify granting database access to the parent.
- The signer refuses an empty/unprepared slashing table. Use `remote-signer dynamodb meta-json`
  to prepare the network-binding item once, with its conditional write. Do not make signer startup
  or a routine Ansible rerun recreate missing metadata; that could hide lost signing history.
- Both tables must be regional, distinct and use string `pk`/`sk` keys. The existing Terraform
  schema matches this. Deletion protection is recommended by the application; these disposable
  recipes still need an explicit, documented cleanup path.

The separate KMS branch and an approved Arm64 EIF/parent artifact still need integration and real
Nitro validation. The passing file-signer run does not validate attested key release, DynamoDB
permissions/conditional writes, NLB routing, concurrent replicas or region/host failure behavior.
