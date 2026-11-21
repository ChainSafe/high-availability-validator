# 10 — Audit record

Findings against `packages/remote-signer` and the parts of `@lodestar/signer` it relies on, and their status. Sources: an independent read-through (2026-11-21), fuzzing and failure injection on a kurtosis devnet, and the hardening end-to-end tests. How each is tested: `docs/pages/remote-signer/testing.md`.

## Findings

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| A1 | High | Number fields given as hex strings decoded to 0 (`parseInt("0x..", 10)`); a block header for slot 0 was signed from a message that said otherwise. Found by fuzzing. | Fixed: every decoded value must re-encode to the input (`fromJsonStrict`, `api/signMessage.ts`). Unread sibling fields in wrapper objects are refused too. |
| A2 | High | The HTTP server never listens, so Node's `headersTimeout` / `requestTimeout` check never started. A silent or slow client held its socket forever. No connection cap. | Fixed: `serve` starts the check (`server.emit("listening")`), explicit timeouts (10 s headers, 20 s request, 30 s keep-alive, 10 s TLS handshake), 768 connections. |
| A3 | High | The body (up to 1 MiB) was read and parsed before the bearer token was checked. 500 connections held about 1 GB. | Fixed: authentication in an `onRequest` hook, before the body. |
| A4 | Medium | File store: a lock file left by a killed process blocked its key forever when it named the current pid (always in a container) or was empty. | Fixed: locks carry a per-process id; leftovers are removed. |
| A5 | Medium | File store: two processes could both judge a lock stale, both take it, and both pass the compare-and-swap: a double signature. | Fixed: the store claims its directory for one process (`owner.lock` with a heartbeat); a second signer refuses to start; a signer whose directory is taken over stops and exits 1. |
| A6 | Medium | `store.type: memory` was accepted silently; a restart empties slashing protection. | Fixed: `start` refuses it without `--dangerously-insecure`; warning at boot. |
| A7 | Low | `bundle create --force` kept the permissions of the file it overwrote. | Fixed: `chmod 0600` after writing. |
| A8 | Low | A client-supplied value (message type, fork name) was echoed whole into error messages and the warn log. | Fixed: at most 64 characters. |
| A9 | Low | `REMOTE_SIGNER_PASSPHRASE` stayed in the environment after the bundles were opened. | Fixed: deleted after loading. |
| A10 | Low | The attested query starts up to 4,096 record reads at once, ahead of signing writes in the same file system queue. Needs a `signing` token. | Open. `specs/performance-optimization.md` #9. |
| A11 | Low | Metric: finding the store already initialized was counted as a compare-and-swap conflict at every restart. | Fixed. |

## Open, by design or not yet built

| # | Item | Note |
| --- | --- | --- |
| O1 | The connection cap is global, not per client | A client that can reach the API can hold all 768 slots with cheap keep-alive requests. On TEE platforms the streams carry no client address; this is for a firewall or load balancer in front. |
| O2 | A deleted record followed by a restart is not detected | Rollback detection lives in memory. The file store cannot do better; a store with integrity (or the TEE design's sealed counters) can. |
| O3 | Host clock | Trusted without a TEE (08). A wrong clock changes what "future" means; it cannot make the signer sign two conflicting messages. Not tested. |
| O4 | 1 MiB body limit against Gloas execution payload envelopes | Unmeasured; may be too small. |
| O5 | Cross-host exclusion relies on file modification times | Two hosts sharing a directory over a network file system with very different clocks could both believe the other is dead. The takeover check (a signer that sees another's claim stops) bounds the overlap to one heartbeat. A shared store with real compare-and-swap is the answer for more than one host. |
| O6 | No per-route rate limit | Authenticated clients are trusted not to flood. |

## Examined and found sound

- Strict decoding, after A1: every typed value, `fork_info`, versioned wrappers (fork must match the message's slot), the public key in the path, the attested query, the signing root.
- Slashing rules and records: double, surround and lower-bound checks; pruning cannot admit what a pruned entry would refuse; zero roots never match.
- Compare-and-swap loop, per-key queue, sign-after-write ordering, atomic temp-file + fsync + rename writes.
- A store timeout after a write that actually landed: no signature is returned, and the next attempt re-reads.
- Authentication: SHA-256 of the token compared in constant time against every hash; roles on every route; an empty `api.auth` fails closed; `401` / `403` and `5xx` bodies reveal nothing.
- Exposure rules: loopback detection fails safe; TLS and tokens mandatory with a TEE whatever the flags say.
- Secrets: no key, password or token in logs, errors, metric labels or responses; tokens enter the config only as hashes.
- Bundle crypto: fresh random data key and nonce per bundle, fixed AAD, bounded scrypt parameters, strict base64, merge by canonical JSON.
- Lifecycle: boot cleanup on failure, idempotent close, drain then destroy, history flushes never reject.
