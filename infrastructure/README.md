# Remote signer infrastructure

Composable Terraform modules, organized by application object and then cloud provider. AWS is the first implementation; Azure and GCP are deferred. Packages under `packages/` do not depend on this directory.

This provisions infrastructure, not a running signer. On the source revision used for this work, the signer library implements S3, DynamoDB and PostgreSQL, but the remote-signer CLI only connects file and memory stores. SSM/Secrets Manager envelope loading and trusted-host KMS release are implemented. Cloud store configuration, independent history selection and Nitro attestation/recipient decryption still need application integration. EC2 requires an operator-built AMI containing the runtime and supervisor. No deployment or cloud-service validation is performed here. Signer root disks are disposable and must not hold authoritative slashing state; the EC2 PostgreSQL option uses separate retained data volumes. These host examples need cloud-store integration before it can be used with live signing keys.

The design and security boundaries are recorded in [infrastructure.md](infrastructure.md). Read its implementation-status section before treating these modules as an HSE deployment.

## Layout

| Object | AWS modules | Purpose |
| --- | --- | --- |
| Slashing store | [`slashing-protection/slashing-store/aws/dynamodb`](slashing-protection/slashing-store/aws/dynamodb), [`slashing-protection/slashing-store/aws/s3`](slashing-protection/slashing-store/aws/s3) | Regional authoritative records; no expiration or runtime delete permission |
| History store | [`slashing-protection/history-store/aws/dynamodb`](slashing-protection/history-store/aws/dynamodb), [`slashing-protection/history-store/aws/s3`](slashing-protection/history-store/aws/s3) | Signing history; application-controlled retention |
| Shared store | [`slashing-protection/shared-store/aws/postgres`](slashing-protection/shared-store/aws/postgres) | One private Multi-AZ RDS primary for either or both stores, in separate SQL tables |
| Secret storage | [`secret-storage/aws/secrets-manager`](secret-storage/aws/secrets-manager), [`secret-storage/aws/ssm`](secret-storage/aws/ssm) | Independent ciphertext objects; publisher owns values outside Terraform |
| KMS | [`kms/aws/bundle`](kms/aws/bundle), [`kms/aws/storage`](kms/aws/storage) | Separate bundle release and service encryption keys |
| IAM | [`iam/aws/operators`](iam/aws/operators), [`iam/aws/publisher`](iam/aws/publisher), [`iam/aws/deployment`](iam/aws/deployment), [`iam/aws/host`](iam/aws/host), [`iam/aws/store`](iam/aws/store) | Publisher/DevOps roles, scoped host deployment, runtime identity and separate enclave store identity |
| PostgreSQL EC2 placement | [`host/aws/postgres-cluster`](host/aws/postgres-cluster) | Shared three-host or split six-host capacity with retained database/etcd disks |
| Host | [`host/aws/ec2`](host/aws/ec2) | Private instance with IMDSv2, encrypted disk and selectable Nitro support |
| Network | [`network/aws/vpc`](network/aws/vpc) | Private subnets in multiple AZs, AWS endpoints, optional NAT per AZ |
| Composition | [`examples/aws`](examples/aws/README.md) | New VPC with separate bootstrap, protected foundation and DevOps host states |

Modules declare provider requirements but contain no provider configurations or backend settings. Pass the appropriate provider into each module in your root. Region/account dependencies and AMI IDs are explicit inputs. The EC2 PostgreSQL module checks metadata for those pinned AMIs, instance types and subnets; it does not discover a latest AMI or read secret values. First-pass ARN construction targets the commercial `aws` partition.

The two stores can use different backends. The AWS example accepts independent `slashing_backend` and `history_backend` selections (`dynamodb`, `s3`, `postgres`). If both select PostgreSQL, they share one database authority. `postgres_hosting = "rds"` retains the managed option; `"ec2"` exports the protected handoff for the [shared/split EC2 root](examples/aws/postgres-cluster/README.md). DynamoDB and S3 use separate resources for each store to keep history pruning away from slashing records. The library can also share a DynamoDB table, but this example intentionally does not grant history deletion over a shared slashing table.

For a future hybrid deployment, compose modules in your own root using provider aliases, or use separate states and exchange only resource identifiers and endpoints. Do not make one cloud's module assume the host or the other store lives in that cloud. Cross-account IAM/resource policies, private connectivity and endpoint TLS trust must be configured for that topology. The bundled example is single-account, single-region; it does not claim turnkey cross-cloud authentication.

## Operator identities and credentials

See [credential management](credentials.md) for the publisher/DevOps split, runtime credentials, rotation and state access. The parent-host identity must not be confused with either human operator identity.

| Mode | Bundle decryption | Store credentials |
| --- | --- | --- |
| `nitro` | Host role plus attested PCR0 matching the publisher-owned approval tag | Separate enclave identity or database account; supplied inside encrypted configuration, never from the parent role |
| `trusted-host` | Ordinary IAM decrypt using the host role | Instance-role credentials for S3/DynamoDB; dedicated database credentials for PostgreSQL |

Nitro release-key policies are sealed against subsequent `PutKeyPolicy` calls; image approval changes only `ApprovedImageSha384` on each release key. Keys start unapproved. The exact runtime principal and attestation requirements cannot be edited by either operator. Changing a sealed policy requires a new key and offline resealing. The external provisioning identity and IAM/organization control plane remain a trust boundary; see [the design](infrastructure.md#release-approval-with-a-fixed-policy). Trusted-host release policies remain mutable by the external provisioner.

Do not switch a live validator set between backends by changing a variable. Provisioning an empty replacement store is not a slashing-safe migration. Every active replica for a validator set must use the same authoritative slashing store. Stop signing before recovery or migration and reconcile all signed history; restoring an older backup while signing continues can lose safety-critical records.

## Offline verification

Requirements: Python 3, Terraform 1.13.x or later (<2), AWS provider 6.x. The deployable examples commit provider dependency locks. Modules inherit the caller's lock. No changes to repository-wide TypeScript, pnpm or Vitest tooling are needed.

```bash
python3 infrastructure/validate.py --terraform terraform
```

The script runs formatting checks, initializes with `-backend=false`, validates every module/root and runs tests that use a mocked AWS provider with plan-only runs. It removes AWS credentials from the child environment and disables metadata credential discovery. Initial installation can download public provider packages; no AWS service calls, live plans or real applies are part of this workflow. Once initialized, `--skip-init` uses installed plugins without provider-registry access.

Tests check store schema/durability, role separation, key release, host hardening and composition. Mocked plans do not prove AWS accepts a policy, that an AMI supports Nitro, that a regional engine version is available, or that network paths and application bootstrap work. Terraform's [provider mocks](https://developer.hashicorp.com/terraform/language/tests/mocking) supply provider schemas and synthetic resource results.

## Data lifecycle

- DynamoDB uses on-demand capacity, `pk`/`sk` string keys matching `DYNAMODB_TABLE_SCHEMA`, PITR and deletion protection. No global-table replicas, TTL or DAX are configured.
- S3 uses general-purpose regional buckets, public-access blocking, bucket-owner-enforced ownership, versioning, TLS-only access and default SSE-KMS. There are no lifecycle expiration rules. History deletion creates delete markers; historical versions still consume storage until a protected retention process is defined. Slashing buckets grant `ListBucket` so a missing object can return 404 to the backend; they grant no runtime delete access.
- RDS is private, encrypted, Multi-AZ, requires TLS, retains backups for 35 days and protects deletion. It manages the admin password in Secrets Manager. Terraform outputs only the secret ARN, never its value. Both store tables and application users need a protected bootstrap process separately, using the [PostgreSQL setup instructions](slashing-protection/shared-store/aws/postgres/README.md).
- Persistent stores, secrets and KMS keys use literal `prevent_destroy` protections. They block Terraform destruction/replacement while the resource remains in configuration, not manual AWS actions or removal of the whole resource block. Decommissioning needs a deliberate reviewed change; do not casually disable protections to make a plan succeed. RDS final snapshot names must be made unique if an earlier final snapshot already exists.
- The example uses separate keys for slashing, history, PostgreSQL, bundle-source encryption and host disks as needed. Each secret object has its own RSA release key, separate from all service encryption keys. Never delete encryption keys while retained data or backups need them.

## Runtime and operational work still required

Build and approve a host AMI; supply a reviewed EIF and its actual measurements for Nitro; install/configure the supervisor and allocator; wire cloud backends and credentials into the CLI; publish encrypted objects as the publisher; initialize stores through a protected process; configure TLS and client authentication; add routing for validator clients and protected database bootstrap. There is no SSH, SSM administration, load balancer or automatic signer startup in these modules.

The VPC allows private API ingress on TCP 9000. Metrics are not exposed. Without NAT it supports the regional AWS endpoints and private PostgreSQL only. Cross-cloud services, image downloads and authenticated clock sources need explicit egress and routes. NAT creates a route but does not itself open security-group egress. A client outside this new VPC needs VPN, peering, transit routing or another deliberate connection.

Use an organization audit trail for IAM/KMS/Secrets Manager changes and an appropriate S3/DynamoDB data-event policy. Application alerts, flow logs, log retention, recovery drills, network time qualification and load balancing remain operator integration work. Provisioned EC2 hosts are infrastructure capacity, not evidence that the current application is ready for high-availability signing.
