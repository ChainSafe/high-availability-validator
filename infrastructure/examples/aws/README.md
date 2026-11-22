# AWS composition example

Read [the design](../../infrastructure.md) before using this scaffold. All inputs are identifiers/configuration, never secret plaintext. No example has been deployed or tested against live services.

| Root | Execution identity | Resources |
| --- | --- | --- |
| `bootstrap/` | Existing protected identity provisioner | Separate publisher and DevOps role trust; no blanket administrator grant |
| `foundation/` | Existing protected foundation provisioner | New VPC, stores, separate secret objects/release keys, runtime roles, operator permissions |
| `hosts/` | DevOps | One private EC2 host per configured subnet for managed/external stores |
| [`postgres-cluster/`](postgres-cluster/README.md) | Protected database provisioner | Three shared hosts or six split hosts, with separate persistent database/etcd volumes |

Bootstrap is optional when your organization already supplies distinct operator roles. The foundation provisioner must be different from both everyday roles. Never make the publisher a foundation administrator. Protect bootstrap/foundation state and all policy/trust-changing capability outside the operator roles.

## Inputs and handoff

Replace the placeholders in `.tfvars.example`, including account, federation identities, region/AZs and host AMI/backing snapshot IDs. Host AMIs contain software, never secrets. Changing the host AMI allowlist is a protected foundation change; updating an EIF on an existing compatible host is a separate DevOps deployment task.

`mode = "nitro"` creates sealed RSA release-key policies. **If applied, these policies cannot later be edited.** There is no approval at creation: the publisher sets `ApprovedImageSha384` after independently verifying a release. A different policy/principal set requires new keys and offline resealing. `mode = "trusted-host"` grants ordinary IAM release to the host and does not seal the provisioner's policy access. Treat modes as separate deployments, not a switch for existing live keys.

Select `slashing_backend` and `history_backend` independently from `dynamodb`, `s3` and `postgres`. If either selects PostgreSQL, pin `postgres_engine_version`; both can share one RDS instance by default. Set `postgres_hosting = "ec2"` and supply three AZs (plus a pinned database AMI for split mode) to export `postgres_cluster_tfvars` instead. The selected initial EC2 test uses `postgres-cluster/shared.tfvars.example`; split placement stays available. Provisioning an empty replacement is not a safe store migration.

`secret_locations` defaults to validator keys, safety configuration and store credentials in Secrets Manager, with TLS and API authorization in advanced SSM SecureString parameters. Each object has a separate inner RSA release key. Add key-group entries or move large objects to Secrets Manager as needed. SSM starts with an invalid non-secret bootstrap marker; a publisher must supply an envelope before loading succeeds.

The new VPC has private KMS, Secrets Manager, SSM and STS endpoints plus S3/DynamoDB gateway endpoints. No NAT, SSH, SSM host administration or public IPs are enabled by default. Add explicit connectivity/egress for external services and client access. EC2 does not automatically start a signer.

After an eventual authorized deployment, transfer only the foundation's `deployment_tfvars` output to DevOps, and `secrets` metadata to the publisher. Do not share the foundation state. The hosts root accepts the exported JSON as its variable file; IAM still limits launch resources if someone edits that file. Backends need independently scoped access because the DevOps provider role denies S3 and role chaining.

DevOps can replace and maintain hosts, manage scoped DynamoDB backups, and restart/start/stop the selected PostgreSQL instance. It cannot reset DB credentials, restore backups, alter records, change secret values, approve releases or rewrite identities. Protected foundation changes remain outside its permissions until constrained infrastructure-maintenance automation exists. Host termination protection is enabled; change it deliberately for replacement and restore it afterward.

## Local checks

```bash
python3 infrastructure/validate.py
```

The script strips cloud credential configuration, uses no backend, and runs only mocked plan tests. The source revision still needs Nitro recipient decryption, a protected credential broker, authenticated safety manifests, cloud-store CLI integration and a recovery protocol before this infrastructure can host an HSE signer. See [implementation status](../../infrastructure.md#implementation-status-and-verification).
