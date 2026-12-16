# AWS infrastructure

Start with a deployment below and the [deployment workflow](docs/deployment.md). Supply your own
account, region, roles, images and S3 state configuration. Terraform provisions resources; Ansible
is invoked separately to configure hosts and, where implemented, launch the application.

| Directory | Responsibility |
| --- | --- |
| `modules/` | Reusable EC2, network, DynamoDB, PostgreSQL, KMS and maintenance modules; providers come from callers |
| `deployments/` | Concrete Terraform roots, example inputs and deployment-specific playbooks |
| `bootstrap/terraform-state/` | Optional creation of an operator-owned encrypted, versioned S3 state bucket |
| `ansible/roles/`, `ansible/playbooks/` | Shared host configuration and explicit operating entry points |
| `tests/enclave/` | Disposable Nitro qualification fixtures, separate from signer deployments |
| `tools/` | Optional lifecycle-record tooling with explicit private output destinations |
| `docs/` | Deployment, application contracts, trust boundaries and migration instructions |

| Deployment | Topology | Implemented scope |
| --- | --- | --- |
| [single-file-signer](deployments/single-file-signer/README.md) | One host; file store | Non-TEE application deployment and live simulation suites |
| [single-dynamodb-signer](deployments/single-dynamodb-signer/README.md) | One Nitro parent; two DynamoDB tables | Infrastructure and Nitro prerequisites; full signer integration pending |
| [ha-dynamodb-signer](deployments/ha-dynamodb-signer/README.md) | Three AZs; NLB; two DynamoDB tables | Non-TEE application deployment and live simulations; Nitro prerequisites also available |
| [single-colocated-postgres-signer](deployments/single-colocated-postgres-signer/README.md) | PostgreSQL and signer prerequisites on one host | Database/bootstrap fixture; full signer integration pending |

These are disposable test recipes. Application integration, sustained testing, automatic replacement
and operational qualification are required before production use. PostgreSQL modules for
[RDS](modules/postgres/rds-postgres/README.md), [Aurora](modules/postgres/aurora-postgres/README.md)
and [EC2](modules/postgres/ec2-postgres/README.md) remain available for composition.

Read the [trust and availability boundaries](docs/architecture.md), [application contract](docs/application-contract.md)
and [bundle provisioning](docs/bundle-provisioning.md) before deploying. Host-trusted operation exposes
keys to host administrators. Nitro prerequisites alone do not establish enclave key isolation.

Terraform tests use mocked providers. Run `terraform init -backend=false`, `terraform validate`,
and `terraform test` in a module or deployment root, then `terraform fmt -check -recursive
infrastructure/aws`. See [Ansible checks](ansible/README.md) and the committed
[live simulation suites](../../packages/remote-signer/test/sim/README.md).
Track unfinished work in the repository's [root TODO](../../TODO.md).
