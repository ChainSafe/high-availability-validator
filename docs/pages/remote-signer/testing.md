# How it is tested

The signer has one rule above all others: a failure may cost a signature, it must never produce a second, conflicting one. This page lists what is tested against that rule, how, and what is not covered yet.

## Layers

| Layer       | What runs                                                                                                                                                                    | Where                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Unit        | Functions and classes in isolation, in memory: no socket, no child process, no start of the whole signer. Temporary files only.                                              | `packages/*/test/unit`                                          |
| In process  | The whole signer, the forwarder and the clients of the store, the time sources and the instance metadata service, in one process over real sockets, against stand-in servers | `packages/*/test/e2e-mainnet`, in folders named as in `src`     |
| End to end  | The built executable as a child process, driven over its API                                                                                                                 | `packages/remote-signer/test/e2e-mainnet/remoteSigner.test.ts`  |
| Hardening   | The same executable under hostile clients, a damaged store, crashes                                                                                                          | `packages/remote-signer/test/e2e-mainnet/hardening.test.ts`     |
| Devnet      | Two signers holding all 256 validator keys of a private network, with lodestar beacon nodes and validator clients                                                            | `kurtosis/`                                                     |
| Adversarial | A rogue client attacking the devnet's signers, then an audit of everything they signed                                                                                       | `kurtosis/adversarial/`                                         |
| Load        | 8,000 keys in one signer                                                                                                                                                     | `packages/remote-signer/test/perf/loadTest.mjs`                 |
| DynamoDB    | The signer on a [DynamoDB store](./dynamodb-store.md), against DynamoDB Local. Only when its address is given.                                                               | `packages/remote-signer/test/e2e-mainnet/dynamodbStore.test.ts` |

```bash
pnpm test:unit
pnpm --filter "./packages/*" build && pnpm test:e2e
```

`test:unit` takes a few seconds. `test:e2e` runs the in-process, end-to-end, hardening and DynamoDB layers of every package, and needs the build: the end-to-end layers start the built executable.

## Signing

| Tested                                                                                                                                            | How                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Every message type a lodestar validator client sends is signed, and the signature verifies against the message                                    | End to end, 16 types; devnet, about 180,000 real requests in the first 20 minutes with no refusal |
| A supplied signing root that does not match the message is refused                                                                                | Unit, end to end                                                                                  |
| A message for another network or another fork is refused                                                                                          | Unit, end to end, adversarial                                                                     |
| A message is only signed if it re-encodes to exactly what was sent: no hex in number fields, no negative or fractional numbers, no unknown fields | Unit; adversarial (250 malformed requests, none signed)                                           |
| A voluntary exit needs the admin token                                                                                                            | In process, end to end, adversarial                                                               |

## Slashing protection

| Tested                                                                                                | How                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A second, different block at a slot is refused                                                        | Unit, end to end; adversarial: every proposed slot of the last 40, on the live chain                                                     |
| A second, different attestation for a target epoch is refused                                         | Unit, end to end; adversarial: all 256 keys                                                                                              |
| Surround votes, both directions                                                                       | Unit, end to end, adversarial                                                                                                            |
| Messages for slots that have not started                                                              | Unit, end to end, adversarial                                                                                                            |
| Many conflicting requests for one key at the same instant: exactly one is signed                      | End to end (20 blocks at once); adversarial (4 attestations per key for all 256 keys at an epoch boundary, 8 blocks per key for 32 keys) |
| The rogue client racing the honest validator client: whoever is first is signed, the other is refused | Adversarial. Where the rogue won, the honest client logged a refusal and carried on.                                                     |
| Refusals hold after a clean restart and after `kill -9`                                               | End to end, hardening, devnet                                                                                                            |
| A data directory of another network is refused at start                                               | End to end                                                                                                                               |
| Two signers on one DynamoDB store: of 20 conflicting attestations or blocks exactly one is signed     | DynamoDB Local. Not yet run against the DynamoDB service.                                                                                |

### The audit

`kurtosis/adversarial/audit.py` reads the signers' own history logs (every signature that wrote a record) and checks, across both signers and all keys:

- no two different blocks at one slot,
- no two different attestations for one target epoch,
- no attestation surrounding another,
- every signature the rogue client was given is in the log,
- no validator on the chain is slashed.

Last run: 129 blocks and 1,024 attestations over 256 keys, 337 signatures obtained by the rogue, no violation.

## Hostile clients

| Tested                                                                                                                                           | How                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| A client that connects and sends nothing, half a header, half a body, or one header line every half second is disconnected within 2 to 5 seconds | Hardening                                        |
| 300 idle connections do not affect signing or shutdown                                                                                           | Hardening                                        |
| Garbage on the wire (a TLS handshake on a plain port, invalid HTTP, 100,000-character paths, 5,000 headers) gets `400` or a closed connection    | Hardening                                        |
| Without a valid token the answer is `401` from the headers alone; the body is never read                                                         | In process                                       |
| Malformed JSON, wrong types, oversized bodies, deep nesting, wrong public keys: never `200`, never `5xx`                                         | Unit, in process, adversarial                    |
| 2,000 valid requests at once                                                                                                                     | Adversarial: all answered in about half a second |

## Damaged store and crashes

| Failure                                                                                                                  | What the signer does                                                                                             | Tested in               |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------- |
| A key's record is garbage, empty or truncated                                                                            | `500` for that key's slashable messages, also after a restart. Other keys and non-slashable messages unaffected. | Hardening               |
| A key's record is deleted or replaced by an older copy while running                                                     | `500` for that key (rollback detected)                                                                           | Hardening, devnet       |
| The store cannot be written                                                                                              | `500` for slashable messages, nothing signed. Works again when the store does.                                   | Hardening               |
| The history log cannot be written                                                                                        | Signing continues                                                                                                | Hardening               |
| `SIGTERM` with 80 requests in flight                                                                                     | Exit 0. Every request that got a signature is refused when repeated differently after restart.                   | Hardening               |
| `kill -9` in the middle of writes, six times in a row                                                                    | Starts every time, no key is left blocked, every signature given is still honoured                               | Hardening               |
| A lock file left behind by a killed signer, including one that names the new process's own pid as happens in a container | Cleared; signing continues                                                                                       | Unit, hardening, devnet |
| A second signer started on the same data directory                                                                       | Refuses to start                                                                                                 | Unit, hardening         |
| The data directory is taken over by another signer                                                                       | The first stops signing and exits 1                                                                              | Unit, hardening         |
| Signer container frozen, killed, stopped and started on the devnet                                                       | Validator clients resume; the chain keeps finalizing; no slot was missed in the first run                        | Devnet                  |

## Bugs these tests found

| Found by                | Bug                                                                                           | Fixed                                         |
| ----------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Fuzzing the live signer | A number field sent as a hex string was read as `0`, and a block header for slot 0 was signed | Yes                                           |
| Slow-client test        | Clients that never finished a request were never disconnected                                 | Yes                                           |
| Code audit              | The request body was read before the bearer token was checked                                 | Yes                                           |
| `kill -9` test          | A leftover lock file blocked a key until someone deleted it by hand                           | Yes                                           |
| Code audit              | Two signers on one directory could both take a key's lock after a crash                       | Yes: one signer per directory is now enforced |

## Not covered

- More than one signer serving the **same** keys. The devnet's two signers hold different keys; a shared store is not built.
- Validator clients other than lodestar.
- A host clock that is wrong or jumps. Without a TEE the signer trusts the system clock for "has this slot started".
- A full disk, and slow or network file systems.
- Deleting a key's record **and then restarting**: the signer no longer knows the record existed. Protect the data directory.
- Long runs. The longest devnet run was about half an hour.
- TLS and bearer tokens on the devnet: lodestar's validator client cannot send a token, so the devnet runs without both. They are covered by in-process and end-to-end tests.

## Running the adversarial tests

With the [devnet](./kurtosis.md) running, take the ports from `kurtosis enclave inspect ha-signer`:

```bash
python3 kurtosis/adversarial/rogue.py http://127.0.0.1:<beacon http> http://127.0.0.1:<signer-1 http> http://127.0.0.1:<signer-2 http>

docker cp <signer-1 container>:/data/history ./history-1
docker cp <signer-2 container>:/data/history ./history-2
python3 kurtosis/adversarial/audit.py http://127.0.0.1:<beacon http> kurtosis/adversarial/rogue.py.obtained.json ./history-1 ./history-2
```

Both exit non-zero on any violation. The rogue client makes honest validators miss duties (that is the point), so finality on the devnet is delayed while it runs.
