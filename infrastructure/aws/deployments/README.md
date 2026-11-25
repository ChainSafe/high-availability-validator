# AWS deployments

Choose a deployment, then use the entry point for your operator role. Resource modules remain in
`../resources/`, and shared host configuration remains in `../ansible/roles/`. Terraform provisions
resources; Ansible is always invoked manually.

| Directory | Responsibility |
| --- | --- |
| `admin/` | Provision infrastructure, perform initial host/application setup, and tear down the deployment |
| `secrets-uploader/` | Publish encrypted application secrets and approve exact enclave measurements |
| `devops/` | Perform subsequent approved software upgrades and scoped health checks |

Each installed deployment has its own infrastructure Terraform state. A role directory is an operator
entry point, not automatically another Terraform state. Root-only database administrator credentials
remain a separate responsibility from application secret publication.

| Deployment | Hosts | Backend / application status |
| --- | --- | --- |
| [single-colocated-postgres-signer](./single-colocated-postgres-signer/README.md) | 1 | PostgreSQL and Nitro prerequisites; application separate |
| [single-file-signer](./single-file-signer/README.md) | 1 | File store outside a TEE; manual image/bundle launch |
| [single-dynamodb-signer](./single-dynamodb-signer/README.md) | 1 | DynamoDB + Nitro prerequisites; application integration separate |
| [ha-dynamodb-signer](./ha-dynamodb-signer/README.md) | 3 AZs | DynamoDB + Nitro + NLB TCP passthrough; application integration separate |

These are disposable AWS test installations. See the [application branch handoff](./DYNAMODB-HANDOFF.md).
Production `colocated-postgres-signer`, `rds-signer`, and `aurora-signer` recipes will follow separately.
