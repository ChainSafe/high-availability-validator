# AWS deployment recipes

Each directory is a Terraform root with its own provider lock and operator-selected state key.
Begin with its `README.md`, copy its example inputs to a private installation directory, and follow
[the common workflow](../docs/deployment.md). Reusable modules live in `../modules/`.

`OPERATIONS.md` describes provisioning and cleanup, `SECRETS.md` describes secret publication,
and `MAINTENANCE.md` describes the available maintenance boundary. These are responsibilities,
not separate state files. Terraform and Ansible entry points live directly in each deployment root.

The [AWS overview](../README.md) lists every retained topology and its implementation status.
