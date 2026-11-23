# Disposable signer DynamoDB tables

Two regional `PAY_PER_REQUEST` tables, each with string `pk` and `sk` keys matching
`DYNAMODB_TABLE_SCHEMA`. Slashing and history use separate tables so history pruning does not
grant deletion of slashing records. No TTL, global replication, table creation permission,
backup/restore permissions, or scan access is granted to the runtime. Test teardown deletes both
tables; the application must never reuse these test keys after teardown.

AWS-managed at-rest encryption is enabled. It is not enclave-only encryption: the parent instance
role can read and alter stored bytes. Application encryption/authentication and attested key release
must be implemented by the application integration. No KMS key-release permission is granted here.
Only strongly consistent base-table reads and conditional writes are suitable for the signing
protocol. An unavailable or ambiguous authoritative state must stop signing.

IAM baseline was generated using IAM Policy Autopilot, then restricted to exact table ARNs and
per-store operations. Replication actions and blanket KMS Decrypt from the generated baseline were
removed: these are single-region tables using the DynamoDB AWS-managed key, not a customer key.
To regenerate the baseline from the repository root:

```sh
uvx iam-policy-autopilot@latest generate-policies \
  packages/signer/src/slashingStore/stores/dynamodb.ts \
  packages/signer/src/historyStore/stores/dynamodb.ts \
  --region us-east-2 --service-hints dynamodb \
  --tf-dir infrastructure/aws/resources/dynamodb --pretty
```

Validate permissions against the final application branch before a live test.
[AWS DynamoDB permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/api-permissions-reference.html),
[AWS-managed encryption keys](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/encryption.usagenotes.html),
[read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html).
