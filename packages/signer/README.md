# @lodestar/signer

Ethereum consensus signer library with slashing protection.

`Signer` signs every validator message type and enforces slashing protection against an `ISlashingStore` it is given. Signing performs I/O through the injected stores; clock reads are synchronous and never query time sources. Obtaining secrets, connecting stores, synchronizing an injected clock, TEEs and high availability are application concerns.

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

| Module                                  | Content                                                                                                                                            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signer.ts`                             | `Signer`: lifecycle, keys, the five signing flows, `attested`                                                                                      |
| `slashingProtection/`                   | Record codec, block / attestation rules, compare-and-swap `SlashingProtection`                                                                     |
| `historyStore/`                         | `IHistoryStore` interface, `HistoryStore` (buffered EIP-3076 signing history), segment naming, retention prune; backends in `historyStore/stores/` |
| `clock.ts`                              | Ethereum slot timing and the compatibility `StoreClock`                                                                                            |
| [`@lodestar/clock`](../clock/README.md) | Independent clock package: synchronous reads, background synchronization, quorum and uncertainty accounting                                        |
| `signing/`                              | Slot guards, fork range, domain / signing root helpers                                                                                             |
| `slashingStore/`                        | `ISlashingStore` interface, `initSlashingStore`, timeout wrapper; backends in `slashingStore/stores/`                                              |

All errors are `SignerError` with a `SignerErrorCode`.

## Bounded time

The default `StoreClock` is a single-source estimate with no accuracy guarantee. For a conditional ±1 s bound, inject a `QuorumClock` with authenticated `TimeSource` adapters and a qualified elapsed counter. It requires four usable operators by default, tolerates one faulty operator, and returns `TIME_UNAVAILABLE` when quorum, freshness or the error budget fails. Configure five operators to allow one unavailable source as well as one incorrect response.

The application calls `await clock.start()` before passing the clock to `Signer.init()`. Initialization verifies that bounded time is available; every signing read then checks freshness and uncertainty synchronously. Expired time causes immediate refusal. Only background synchronization can restore availability. `signer.status().ready` also reflects bounded-clock availability.

Slot guards use conservative interval endpoints; block and attestation checks additionally cap store time with the independent lower bound before each CAS attempt. Close the signer before calling `await clock.close()` and closing adapter transports. An injected clock can be shared: the signer never starts or closes it. The default compatibility `StoreClock` is started and closed by the signer and refreshes in the background; the former `trustElapsed: false` mode is unsupported because synchronous reads require elapsed time.

Network NTS adapters and platform checks are not included; see [the clock package](../clock/README.md) and [the sourced design](../../specs/remote-signer/08-clock.md) for contracts, assumptions and deployment requirements.

## Store backends

One entry point per backend and store, so an application loads only what it uses. The application builds the client or connection and owns its lifetime.

| Backend    | `@lodestar/signer/slashingStore/stores/<backend>`    | `@lodestar/signer/historyStore/stores/<backend>`   | Takes                                                              |
| ---------- | ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `memory`   | `MemorySlashingStore` (from `@lodestar/signer`)      | `MemoryHistoryStore` (from `@lodestar/signer`)     | — (tests only)                                                     |
| `file`     | `FileSlashingStore`                                  | `FileHistoryStore`                                 | `dir` (dev, single signer)                                         |
| `s3`       | `S3SlashingStore`                                    | `S3HistoryStore`                                   | `S3Client`, `bucket`, optional `prefix`                            |
| `dynamodb` | `DynamoDbSlashingStore`, `DYNAMODB_TABLE_SCHEMA`     | `DynamoDbHistoryStore`, `DYNAMODB_TABLE_SCHEMA`    | `DynamoDBClient`, `tableName`                                      |
| `postgres` | `PostgresSlashingStore`, `postgresSlashingSchemaSql` | `PostgresHistoryStore`, `postgresHistorySchemaSql` | any `{query(text, values)}` (e.g. a `pg` `Pool`), optional `table` |
