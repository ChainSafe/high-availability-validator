# Provision the DynamoDB store and bundle key

Run from `single-dynamodb-signer/admin` or `ha-dynamodb-signer/admin`. Terraform owns the tables,
store IAM user, KMS key and policies. The signer CLI only encodes network metadata and creates
or opens encrypted bundles. The application build must include the DynamoDB and KMS integrations
from PRs #15 and #16. Terraform does not launch the signer or manage secret values.

## Create the infrastructure

Use the configured `bootstrap_admin_role_arn` for Terraform and key administration. It must be
independent of the parent roles. Build the approved EIF as described in `enclave/README.md` and
carry its public `measurements.json` to this directory. Put the AMI and administrator role in
`terraform.tfvars`, then copy the measurements into a Terraform input file:

```sh
jq '{enclave_measurements: .Measurements}' measurements.json > enclave.auto.tfvars.json
terraform init
terraform plan -out=test.tfplan
python3 ../../../log-terraform.py test.tfplan
terraform output -json application_config > application-config.json
terraform output -raw kms_key_arn > kms-key-arn.txt
aws kms get-public-key --key-id "$(cat kms-key-arn.txt)" --region us-east-2 > public-key.json
```

Review and commit the lifecycle log after a live apply. `public-key.json` is the exact AWS CLI
output accepted by `bundle create`; transport it safely to the offline machine. No KMS private
key or validator secret enters Terraform. The table schemas are string `pk`/`sk`, the tables are
regional and distinct, and deletion protection is enabled.

## Initialize a new store once

An administrator must authorize this step only for a new store. Do not run it on ordinary
bootstrap, restart or infrastructure refresh, and do not repair a missing store by recreating it.
The genesis binding is an application format; keep its encoder in the application:

```sh
remote-signer dynamodb meta-json \
  --slashingTable "$(jq -r .store.slashing_table application-config.json)" \
  --network hoodi > meta.json
aws dynamodb put-item --region us-east-2 --cli-input-json file://meta.json
```

The conditional write refuses to overwrite an existing `meta` item. Terraform deliberately does
not manage this item: automatic recreation could hide lost signing history. Use the actual network,
or `--genesisValidatorsRoot`/`--genesisStateFile` for a custom network.

## Create store credentials outside Terraform

On the trusted operator machine:

```sh
umask 077
aws iam create-access-key --user-name "$(terraform output -raw store_user_name)" > access-key.json
jq -j .AccessKey.SecretAccessKey access-key.json > secret-access-key.txt
```

Record the access-key creation in the resource lifecycle log without logging its secret. Carry the
credentials to the offline bundle machine; never install them on the parent instance. The IAM user
has store-only permissions and no KMS access. The parent roles have no database permissions.

Create a complete bundle using `--keyRelease.publicKey public-key.json`,
`--store.type dynamodb`, `--store.region us-east-2`, the two table names,
`--store.accessKeyId` and `--store.secretAccessKeyFile secret-access-key.txt`, together with the
validator keys, API TLS/auth and network settings. Remove the temporary plaintext credential files
after the offline handoff. See the application's bundle documentation for the full command.

For rotation, create a second access key, rebuild the encrypted bundle and restart every replica
before revoking the old key. Log creation/deletion. Terraform never stores either secret key.

## Image upgrades and teardown

For an image upgrade, replace `enclave_measurements` with the approved image's measurements and
review/apply the Terraform plan. Only the key policy changes; keep the existing KMS key and bundle.
An unapproved or debug image, or a parent request without attestation, must remain denied. Verify
these properties against real KMS before a production rollout; mock-provider tests do not prove IAM.

Before test teardown, stop all signers and delete/revoke the store user's access keys. Apply
`deletion_protection_enabled = false` in a separate saved plan, then create a saved destroy plan.
Apply both through `log-terraform.py`. Destruction deletes the tables and schedules KMS key deletion;
retain the log and verify cleanup. Never reuse the validator keys with an empty replacement store.
