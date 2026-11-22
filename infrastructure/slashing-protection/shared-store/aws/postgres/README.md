# Shared PostgreSQL store

This module creates one private Multi-AZ RDS PostgreSQL instance. Slashing records and signing history use separate tables in the `signer` database. Use the instance's primary endpoint; the library refuses a standby. No read replica or multi-writer configuration is provisioned.

**Adapter compatibility is not yet qualified for this RDS module.** The hardened slashing adapter
requires non-empty native `synchronous_standby_names`; Multi-AZ storage replication alone does not
satisfy that check. Retain this provisioning option, but verify its commit/failover semantics and adapter
integration before selecting it for authoritative signing. Do not disable the check to make it start.

Admin must initialize the SQL schema and application identity outside Terraform. Use a host with a deliberately authorized private network path; the example database security group initially admits the signer subnet ranges only. Connect with the RDS CA bundle and hostname verification (`sslmode=verify-full`). Retrieve the managed admin secret through an approved admin workflow without logging it or inserting it into Terraform.

Generate the table DDL from the checked-out signer library's `postgresSlashingSchemaSql()` and `postgresHistorySchemaSql()` exports after building the packages. This keeps the database definition aligned with the adapters instead of maintaining a second schema in Terraform. Execute the DDL as admin, only for the stores selected in the deployment.

Create a dedicated login (for example `signer_app`) separately from `signer_admin`. Restrict database/schema privileges, then grant:

| Object | Application privileges |
| --- | --- |
| Database `signer` | `CONNECT` |
| Schema containing the tables | `USAGE`, no `CREATE` |
| `slashing_records` | `SELECT`, `INSERT`, `UPDATE`; no `DELETE`, `TRUNCATE`, ownership or DDL |
| `signing_history` | `SELECT`, `INSERT`, `DELETE`; no ownership or DDL |

Remove unnecessary `PUBLIC` schema creation/database connection privileges as appropriate to the dedicated database. Use separate logins if the two stores have different credential boundaries. Never run the signer as the RDS admin or table owner. Admin supplies/rotates the login password through a secure database workflow and an encrypted bundle; Terraform neither creates nor reads that password.

Use the application's slashing-store initialization routine to bind the authoritative store to the intended genesis validators root. Merely creating SQL tables does not initialize network metadata. When only one store uses PostgreSQL, initialize and grant only that store's table.

`iam_authentication_enabled` is an optional foundation capability, not a complete runtime integration. It needs additional SQL/IAM grants and connection-time token refresh; see [credentials](../../../../credentials.md#store-credentials). For TLS behavior, see [AWS PostgreSQL SSL](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html).

No SQL provider, local-exec provisioner, secret lookup or connection to a database is part of validation.
