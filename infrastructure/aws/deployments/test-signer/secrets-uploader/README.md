# Secrets uploader

This entry point is for encrypted application-secret publication and approval of exact enclave
measurements. It must not grant host access, database login, deployment, or infrastructure teardown.

There is no uploader command or IAM grant in the infrastructure/bootstrap phase. The separate
[application integration](../APPLICATION-HANDOFF.md) will define the encrypted bundle, immutable
artifact/measurement manifest, publication command, and constrained approval operation. Admin then
performs the first deployment; DevOps performs approved upgrades later.

The emergency PostgreSQL administrator password is **not** an application secret managed by this
role. Account root prepares that secret through the [admin procedure](../admin/README.md), with only
its SCRAM verifier delivered to the host. Do not publish validator keys or signer credentials into
the Ansible transfer bucket or Terraform state.
