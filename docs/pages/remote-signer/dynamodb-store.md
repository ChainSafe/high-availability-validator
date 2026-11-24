# DynamoDB store

Slashing protection and signing history in Amazon DynamoDB instead of a local directory. Several signers can share one store: every signature is one conditional write, and only one of two conflicting writes succeeds.

A store is **two tables**: one for the slashing records, one for the signing history. They are never the same table.

Tested against DynamoDB Local 3.3.2, the emulator AWS publishes. **Not yet run against the DynamoDB service.** The steps below are the first run.

## Who does what

| Step | Who                    | Result                                                      |
| ---- | ---------------------- | ----------------------------------------------------------- |
| 1    | AWS administrator      | The two tables, and the item that binds them to one network |
| 2    | AWS administrator      | An IAM user with the store's policy, and its access key     |
| 3    | Whoever builds bundles | A bundle with the access key                                |
| 4    | Whoever runs signers   | A signer started from the bundle                            |

The signer never creates a table or the network binding: it refuses to start on tables nobody prepared, so a wrong, empty or re-created table cannot quietly become a new slashing history for keys that have signed before.

The commands use AWS CLI version 2 and `jq`. `remote-signer dynamodb ...` only prints JSON. It connects to nothing.

```bash
REGION=eu-west-1
SLASHING_TABLE=remote-signer-hoodi-slashing
HISTORY_TABLE=remote-signer-hoodi-history
IAM_USER=remote-signer-store
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
```

## 1. Tables and network binding

```bash
remote-signer dynamodb table-json --slashingTable $SLASHING_TABLE > slashing-table.json
remote-signer dynamodb table-json --historyTable $HISTORY_TABLE > history-table.json
aws dynamodb create-table --region $REGION --cli-input-json file://slashing-table.json
aws dynamodb create-table --region $REGION --cli-input-json file://history-table.json
aws dynamodb wait table-exists --region $REGION --table-name $SLASHING_TABLE
aws dynamodb wait table-exists --region $REGION --table-name $HISTORY_TABLE

remote-signer dynamodb meta-json --slashingTable $SLASHING_TABLE --network hoodi > meta.json
aws dynamodb put-item --region $REGION --cli-input-json file://meta.json
```

- `table-json` prints one definition per run: `--slashingTable` for the one, `--historyTable` for the other.
- Both tables have the partition key `pk` and the sort key `sk`, both strings, on-demand capacity, and deletion protection.
- `meta.json` writes one item into the slashing table. Running `put-item` again fails with `ConditionalCheckFailedException` and changes nothing. The history table starts empty.
- For a custom network use `--genesisValidatorsRoot 0x...` or `--genesisStateFile genesis.ssz` instead of `--network`.
- Not global tables: the signer refuses a table that has replicas in other Regions.

## 2. Access key

```bash
remote-signer dynamodb policy-json --region $REGION --account $ACCOUNT \
  --slashingTable $SLASHING_TABLE --historyTable $HISTORY_TABLE > policy.json

aws iam create-user --user-name $IAM_USER
aws iam put-user-policy --user-name $IAM_USER --policy-name remote-signer-store \
  --policy-document file://policy.json

(umask 077; aws iam create-access-key --user-name $IAM_USER --output json > access-key.json)
jq -r .AccessKey.AccessKeyId access-key.json
(umask 077; jq -j .AccessKey.SecretAccessKey access-key.json > secret-access-key.txt)
```

`policy.json`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SignerSlashingRecords",
      "Effect": "Allow",
      "Action": ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:eu-west-1:111122223333:table/remote-signer-hoodi-slashing"
    },
    {
      "Sid": "SignerHistory",
      "Effect": "Allow",
      "Action": ["dynamodb:DescribeTable", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"],
      "Resource": "arn:aws:dynamodb:eu-west-1:111122223333:table/remote-signer-hoodi-history"
    }
  ]
}
```

- The key can read and write slashing records and can never delete or list them. Listing and deleting is granted on the history table only.
- The signer deletes history only when started with `--history.retention` above `0`. Otherwise add `--no-pruneHistory` and the policy has no `dynamodb:DeleteItem`.
- Give the key nothing else, and use it for nothing else.

## 3. Bundle

```bash
export REMOTE_SIGNER_PASSPHRASE='...'
remote-signer bundle create --out bundle.json --network hoodi \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt \
  --store.type dynamodb --store.region $REGION \
  --store.slashingTable $SLASHING_TABLE --store.historyTable $HISTORY_TABLE \
  --store.accessKeyId "$(jq -r .AccessKey.AccessKeyId access-key.json)" \
  --store.secretAccessKeyFile secret-access-key.txt

rm access-key.json secret-access-key.txt
```

- Both table names are required, and they must differ. `bundle create` refuses one table for both.
- The secret access key is read from a file; no flag takes it. It is in the bundle, encrypted, and nowhere else afterwards.
- Without `--store.endpoint` the signer connects to `https://dynamodb.<region>.amazonaws.com` and checks its certificate against the roots built into Node.js.
- `--store.endpoint https://...` names another endpoint, such as a VPC endpoint. `--store.ca roots.pem` replaces the trusted roots.
- Rotating the access key means a new bundle and a restart.

## 4. Start

```bash
remote-signer start --bundle bundle.json
```

The log of a good start:

```
info: Remote signer starting version=0.1.0, tee=none, network=hoodi, ..., store=dynamodb, storeEndpoint=https://dynamodb.eu-west-1.amazonaws.com, storeSlashingTable=remote-signer-hoodi-slashing, storeHistoryTable=remote-signer-hoodi-history, history=true, clock=system
info: DynamoDB store endpoint=https://dynamodb.eu-west-1.amazonaws.com, region=eu-west-1, slashingTable=remote-signer-hoodi-slashing, historyTable=remote-signer-hoodi-history, accessKey=...WXYZ
info: Signer initialized history=true
info: Keys loaded count=1
info: Remote signer ready host=127.0.0.1, port=9000, tls=false, auth=false, tee=none
```

`accessKey` shows the last four characters of the access key ID. The secret is never logged.

After the first block or attestation, the record is in the slashing table:

```bash
aws dynamodb query --region $REGION --table-name $SLASHING_TABLE --consistent-read \
  --key-condition-expression 'pk = :pk' \
  --expression-attribute-values '{":pk":{"S":"attestation/0x<pubkey>"}}' \
  --query 'Items[0].v.N'
```

This needs your own credentials: the signer's key cannot run it. The history table gets its first item within about 12 seconds of the first signature, or when the signer stops.

## What the signer checks at start

| Check                                                     | Message when it fails                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| TLS: certificate from the trusted roots, for the name     | `DescribeTable failed: ... self-signed certificate`, `... altnames`                                |
| The access key is accepted                                | `DynamoDB refused the store's access key ...WXYZ (...)`                                            |
| Both tables exist                                         | `DynamoDB table ... does not exist in <region> at <endpoint>`                                      |
| Each is `ACTIVE`                                          | `DynamoDB table ... is CREATING: the store needs it ACTIVE`                                        |
| Each has the key schema `pk` (HASH, S) + `sk` (RANGE, S)  | `DynamoDB table ... has the key schema ...`                                                        |
| Neither is a global table                                 | `DynamoDB table ... is a global table (replicas in ...)`                                           |
| They are two tables                                       | `The dynamodb store needs two tables`, `DynamoDB tables ... and ... are one table`                 |
| The network binding exists and is for this network        | `... has no meta record for a network`, `Store meta is bound to a different genesisValidatorsRoot` |
| The key may read and write records                        | `The store's access key ...WXYZ is not allowed dynamodb:PutItem on table <slashing table>`         |
| The key may list and append history                       | `... is not allowed dynamodb:Query on table <history table>`, `... dynamodb:PutItem ...`           |
| With `--history.retention` above 0: it may delete history | `... is not allowed dynamodb:DeleteItem on table <history table>`                                  |

None of these checks changes a table. Each write permission is proved with a write whose condition cannot hold.

A table without deletion protection starts with a warning.

## While it runs

- If DynamoDB cannot be reached, each message that needs it fails with `500` and no signature. The signer keeps running and reconnects by itself.
- Stopping the signer flushes the signing history and closes its connections.
- The signer connects to the one endpoint in the log line and to nothing else for the store. Outbound TCP 443 to it is all the firewall needs for the store.

## Rules

- **Never restore the slashing table from a backup, and never point a bundle with used keys at a new table**, while its keys are active. The signer would no longer know what it signed.
- Anyone who may write the slashing table in the AWS account can change or delete the records. The signer cannot prevent that; it detects some rollbacks while it runs, none across a restart.
- The history table is a log for audits. Losing it loses the log, not the protection.
- Records are stored as readable JSON. They contain public keys, slots, epochs and signing roots, no secret keys.

## DynamoDB Local

For a test without AWS. DynamoDB Local speaks plain HTTP, which the signer accepts only on a loopback address (or with `--dangerously-insecure`), never in a TEE.

```bash
docker run -d --name remote-signer-ddb-test -p 127.0.0.1:58000:8000 \
  amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory -sharedDb

export AWS_ACCESS_KEY_ID=AKIATESTSIGNERSTORE0 AWS_SECRET_ACCESS_KEY=local AWS_ENDPOINT_URL=http://127.0.0.1:58000
aws dynamodb create-table --region eu-west-1 --cli-input-json file://slashing-table.json
aws dynamodb create-table --region eu-west-1 --cli-input-json file://history-table.json
aws dynamodb put-item --region eu-west-1 --cli-input-json file://meta.json

remote-signer bundle create ... --store.type dynamodb --store.region eu-west-1 \
  --store.slashingTable $SLASHING_TABLE --store.historyTable $HISTORY_TABLE \
  --store.endpoint http://127.0.0.1:58000 \
  --store.accessKeyId AKIATESTSIGNERSTORE0 --store.secretAccessKeyFile any-secret.txt
```

DynamoDB Local checks no signature and no policy, and takes table names that differ only in letter case for one table. The test suite puts a TLS server that checks signatures before it:

```bash
pnpm build
REMOTE_SIGNER_TEST_DYNAMODB_ENDPOINT=http://127.0.0.1:58000 \
  pnpm vitest run --project e2e-mainnet packages/remote-signer/test/e2e-mainnet/dynamodbStore.test.ts
```

The suite creates and deletes its own tables. Use an instance you can throw away.
