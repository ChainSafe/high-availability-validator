# PostgreSQL and Nitro EC2 placement

Reusable host module for three-AZ shared or split signer/PostgreSQL placement. Use the
[composition example](../../../examples/aws/postgres-cluster/README.md) for the protected foundation
handoff, selected three-host test configuration and operational prerequisites.

Shared mode explicitly trusts combined-host administrators for database integrity. Split mode keeps
database profiles, encryption keys and host tags separate so the caller can maintain separate access.
The caller must protect database state and administration outside signer-only roles.

This module provisions hosts, persistent disks and cluster security groups. `runtime_contract` records
configuration for an independently prepared, approved AMI; it does not install PostgreSQL/Patroni/etcd
or start an enclave. CPU and memory reservations must be applied before parent services start and
retained across enclave restarts. Terraform verifies EC2 capacity and AMI architecture, not EIF contents.
