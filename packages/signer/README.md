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

`clock` is a required option and the signer's only time authority. The choice states who is trusted for time:

| Platform                                     | Clock         | Time I/O                                                    |
| -------------------------------------------- | ------------- | ----------------------------------------------------------- |
| Trusted host (known operator and OS, no TEE) | `SystemClock` | None: reads the host wall clock                             |
| Untrusted host (TEE)                         | `QuorumClock` | Background rounds to authenticated sources; never on a read |
| Single-source compatibility                  | `StoreClock`  | Background `meta` read every 30 s; never on a read          |

`SystemClock` needs no startup and makes no external calls; its zero-width interval is the operator's assertion that the host clock is synchronized. `StoreClock` has no accuracy guarantee. For a conditional ±1 s bound, inject a `QuorumClock` with authenticated `TimeSource` adapters and a qualified elapsed counter. It requires four usable operators by default, tolerates one faulty operator, and returns `TIME_UNAVAILABLE` when quorum, freshness or the error budget fails. Configure five operators to allow one unavailable source as well as one incorrect response.

The application starts the clock, where it has a `start()`, before passing it to `Signer.init()`. Initialization verifies that time is available; every signing read then checks the clock interval synchronously. Unavailable time causes immediate refusal; only the clock itself can restore availability. `signer.status().ready` also reflects clock availability.

Slot guards use conservative interval endpoints; block and attestation checks read the interval's lower endpoint before each CAS attempt. Store time is not a signing input, except through a `StoreClock`. The signer never starts or closes the clock, so it can be shared: close the signer first, then the clock and its transports. A `StoreClock` must be started for background polling; its former `trustElapsed: false` mode is unsupported because synchronous reads require elapsed time.

Network NTS adapters and platform checks are not included; see [the clock package](../clock/README.md) and [the sourced design](../../specs/remote-signer/08-clock.md) for contracts, assumptions and deployment requirements.

`Signer.init()` also captures a permanent boot floor from the upper endpoint plus the 2000 ms future
tolerance. Blocks at/below its slot, attestations at/below its target epoch or with a source below that
epoch, and identical re-signs there return `BOOT_FLOOR_REFUSED`. This applies to every clock and embedded
use, without an opt-out. Attestations resume when justification reaches the boot epoch; without progress,
the stall is unbounded. Pre-genesis startup has no floor only when the upper endpoint plus tolerance is
still before genesis. See [rules and safety boundary](../../specs/remote-signer/03-slashing-store.md#boot-floor-both-duties).

## Store backends

One entry point per backend and store, so an application loads only what it uses. The application builds the client or connection and owns its lifetime.

| Backend    | `@lodestar/signer/slashingStore/stores/<backend>`    | `@lodestar/signer/historyStore/stores/<backend>`   | Takes                                                              |
| ---------- | ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `memory`   | `MemorySlashingStore` (from `@lodestar/signer`)      | `MemoryHistoryStore` (from `@lodestar/signer`)     | — (tests only)                                                     |
| `file`     | `FileSlashingStore`                                  | `FileHistoryStore`                                 | `dir` (dev, single signer)                                         |
| `s3`       | `S3SlashingStore`                                    | `S3HistoryStore`                                   | `S3Client`, `bucket`, optional `prefix`                            |
| `dynamodb` | `DynamoDbSlashingStore`, `DYNAMODB_TABLE_SCHEMA`     | `DynamoDbHistoryStore`, `DYNAMODB_TABLE_SCHEMA`    | `DynamoDBClient`, `tableName`                                      |
| `postgres` | `PostgresSlashingStore`, `postgresSlashingSchemaSql` | `PostgresHistoryStore`, `postgresHistorySchemaSql` | any `{query(text, values)}` (e.g. a `pg` `Pool`), optional `table` |
