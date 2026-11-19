# @lodestar/signer

Ethereum consensus signer library with slashing protection.

`Signer` signs every validator message type and enforces slashing protection against an `ISlashingStore` it is given. It performs no I/O except through the injected stores and clock. Obtaining secrets, connecting stores, TEEs and high availability are application concerns.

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
| `clock.ts`            | Slot timing, the `Clock` interface, `SystemClock` and `StoreClock`                                                                                 |
| `clock/quorum.ts`     | `QuorumClock`: bounded time from independent authenticated source adapters; exchange uncertainty and drift accounting                              |
| `signing/`            | Slot guards, fork range, domain / signing root helpers                                                                                             |
| `slashingStore/`      | `ISlashingStore` interface, `initSlashingStore`, timeout wrapper; backends in `slashingStore/stores/`                                              |

All errors are `SignerError` with a `SignerErrorCode`.

## Bounded time

The default `StoreClock` is a single-source estimate with no accuracy guarantee. For a conditional ±1 s bound, inject a `QuorumClock` with authenticated `TimeSource` adapters and a qualified elapsed counter. It requires four usable operators by default, tolerates one faulty operator, and returns `TIME_UNAVAILABLE` when quorum, freshness or the error budget fails. Configure five operators to allow one unavailable source as well as one incorrect response.

`Signer.init()` establishes bounded time before returning. Slot guards use conservative interval endpoints; block and attestation checks additionally cap store time with the independent lower bound before each CAS attempt. The application owns adapter connections and polling policy. Network NTS adapters and platform checks are not included; see [the clock design](../../specs/remote-signer/08-clock.md) for contracts, assumptions and deployment requirements.
