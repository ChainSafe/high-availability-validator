# Application integration contract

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
history writers must not overwrite each other's segments. Terraform creates a separate store IAM
user with DescribeTable/GetItem/PutItem on slashing
and DescribeTable/GetItem/PutItem/Query on history, plus DeleteItem when pruning is enabled.
Parent roles have no database permissions. Create access keys outside Terraform on a trusted
operator machine and place them only inside the encrypted bundle. The deployment exports
`store_user_name`; key rotation requires a new bundle and a restart of every replica.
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
