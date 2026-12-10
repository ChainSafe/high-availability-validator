# Signer DynamoDB provisioning

Terraform owns the two regional `PAY_PER_REQUEST` tables, their string `pk`/`sk` schema,
and a dedicated store IAM user. Slashing records and history always use separate tables.
Only the encrypted signer bundle receives the user's access key; parent instance roles have
no database permissions. Terraform creates no access keys, so credentials never enter state.

Both tables have AWS-managed encryption and deletion protection by default. There is no TTL,
replication or runtime permission to create/delete tables, scan, or delete slashing records.
`prune_history = false` removes history deletion permission. `DescribeTable` is allowed on both
tables for the application's read-only startup checks. Encryption at rest does not replace the
application's trust and slashing-protection model.

The deployment exports `store_user_name` and the table names in `application_config`.
Create the user's access key on a trusted operator machine with `aws iam create-access-key`,
and put it in the encrypted bundle. Rotate by creating a replacement key, rebuilding the bundle,
restarting all replicas and then revoking the old key. Never send these credentials to the parent.

Prepare a new store explicitly with `remote-signer dynamodb meta-json` and a conditional
`aws dynamodb put-item`; the encoder uses the application's canonical network metadata format.
Terraform does not manage that item: refreshing/applying infrastructure or starting a signer
must not recreate metadata after signing history is lost. The runtime requires the prepared item.

For deliberate test teardown, stop every signer, revoke/delete the user's access keys, set
`deletion_protection_enabled = false` and apply that change before destroying the installation.
Never reuse the test validator keys against a fresh store. Existing installations must revoke
parent table permissions and switch to bundle-only credentials before launching the enclave.

The IAM Policy Autopilot baseline was narrowed to exact table ARNs and the relevant operations;
replication and blanket KMS permissions are unnecessary. Regenerate it after integrating #15:

```sh
uvx iam-policy-autopilot@latest generate-policies \
  packages/signer/src/slashingStore/stores/dynamodb.ts \
  packages/signer/src/historyStore/stores/dynamodb.ts \
  packages/remote-signer/src/node/dynamodb.ts \
  --region us-east-2 --service-hints dynamodb \
  --tf-dir infrastructure/aws/resources/dynamodb --pretty
```

[AWS DynamoDB permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/api-permissions-reference.html),
[AWS-managed encryption](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/encryption.usagenotes.html).
