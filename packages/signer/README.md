# @lodestar/signer

Ethereum consensus signer library with slashing protection.

`Signer` signs every validator message type and enforces slashing protection against an `ISlashingStore` it is given. It performs no I/O except through the injected stores. Obtaining secrets, connecting stores, TEEs and high availability are application concerns.

Spec: `specs/remote-signer/02-signer.md`, `03-slashing-store.md`, `03c-signing-history.md`.

## Usage

```ts
import {KeyScheme, MemoryHistoryStore, MemorySlashingStore, Signer, initSlashingStore} from "@lodestar/signer";

const store = new MemorySlashingStore(); // tests only; use a real backend in production
await initSlashingStore(store, genesisValidatorsRoot); // creates `meta` once per store

const signer = await Signer.init({
  network: {genesisValidatorsRoot, genesisTime, chainConfig},
  store,
  history: {store: new MemoryHistoryStore(), retentionDays: 0},
  logger,
});

const {pubkey} = signer.addKey({scheme: KeyScheme.bls12381, secretKey});
const signature = await signer.signAttestation(pubkey, attestationData, forkInfo);

await signer.close(); // the application closes the stores afterwards
```

## Components

| Module                | Content                                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signer.ts`           | `Signer`: lifecycle, keys, the five signing flows, `attested`                                                                                      |
| `slashingProtection/` | Record codec, block / attestation rules, compare-and-swap `SlashingProtection`                                                                     |
| `historyStore/`       | `IHistoryStore` interface, `HistoryStore` (buffered EIP-3076 signing history), segment naming, retention prune; backends in `historyStore/stores/` |
| `clock.ts`            | Slot timing and the store-time clock used by slot guards                                                                                           |
| `signing/`            | Slot guards, fork range, domain / signing root helpers                                                                                             |
| `slashingStore/`      | `ISlashingStore` interface, `initSlashingStore`, timeout wrapper; backends in `slashingStore/stores/`                                              |

All errors are `SignerError` with a `SignerErrorCode`.

## Store backends

One entry point per backend and store, so an application loads only what it uses. The application builds the client or connection and owns its lifetime.

| Backend    | `@lodestar/signer/slashingStore/stores/<backend>`    | `@lodestar/signer/historyStore/stores/<backend>`   | Takes                                                              |
| ---------- | ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `memory`   | `MemorySlashingStore` (from `@lodestar/signer`)      | `MemoryHistoryStore` (from `@lodestar/signer`)     | — (tests only)                                                     |
| `file`     | `FileSlashingStore`                                  | `FileHistoryStore`                                 | `dir` (dev, single signer)                                         |
| `s3`       | `S3SlashingStore`                                    | `S3HistoryStore`                                   | `S3Client`, `bucket`, optional `prefix`                            |
| `dynamodb` | `DynamoDbSlashingStore`, `DYNAMODB_TABLE_SCHEMA`     | `DynamoDbHistoryStore`, `DYNAMODB_TABLE_SCHEMA`    | `DynamoDBClient`, `tableName`                                      |
| `postgres` | `PostgresSlashingStore`, `postgresSlashingSchemaSql` | `PostgresHistoryStore`, `postgresHistorySchemaSql` | any `{query(text, values)}` (e.g. a `pg` `Pool`), optional `table` |
