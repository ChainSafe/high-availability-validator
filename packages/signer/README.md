# @lodestar/signer

Ethereum consensus signer library with slashing protection.

`SignerCore` signs every validator message type and enforces slashing protection against an `ISlashingStore` it is given. It performs no I/O except through the injected stores. Obtaining secrets, connecting stores, TEEs and high availability are application concerns.

Spec: `specs/remote-signer/02-signer.md`, `03-slashing-store.md`, `03c-signing-history.md`.

## Usage

```ts
import {KeyScheme, MemoryHistoryStore, MemorySlashingStore, SignerCore, initSlashingStore} from "@lodestar/signer";

const store = new MemorySlashingStore(); // tests only; use a real backend in production
await initSlashingStore(store, genesisValidatorsRoot); // creates `meta` once per store

const signer = await SignerCore.init({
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
| `signerCore.ts`       | `SignerCore`: lifecycle, keys, the five signing flows, `attested`                                                                                  |
| `slashingProtection/` | Record codec, block / attestation rules, compare-and-swap `SlashingProtection`                                                                     |
| `historyStore/`       | `IHistoryStore` interface, `HistoryStore` (buffered EIP-3076 signing history), segment naming, retention prune; backends in `historyStore/stores/` |
| `clock.ts`            | Slot timing and the store-time clock used by slot guards                                                                                           |
| `signing/`            | Slot guards, fork range, domain / signing root helpers                                                                                             |
| `slashingStore/`      | `ISlashingStore` interface, `initSlashingStore`, timeout wrapper; backends in `slashingStore/stores/`                                              |

All errors are `SignerError` with a `SignerErrorCode`.
