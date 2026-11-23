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

The first implementation is [single-colocated-postgres-signer](./single-colocated-postgres-signer/README.md): one disposable EC2 host intended
to colocate PostgreSQL and the signer. Infrastructure/bootstrap comes first; application integration
is a separate branch. Production `colocated-postgres-signer`, `rds-signer`, and `aurora-signer`
deployments will use three AZs and will be added when implemented.
