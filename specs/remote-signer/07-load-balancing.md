# 07 — Load Balancing

How to put N signers behind one address without moving where TLS ends (D6).

## Rule

The load balancer forwards TCP. It never terminates TLS.

| Load balancer type | Supported | Why |
| --- | --- | --- |
| Passthrough (layer 4, TCP) | Yes | TLS and mTLS run end to end between validator client and signer |
| TLS-terminating (layer 7, or layer 4 with a TLS listener) | No | The load balancer would see and could forge requests and responses |

Safety never depends on the load balancer. It can route anything anywhere; the slashing store arbitrates (D3).

## Topology

```mermaid
graph LR
  VC1["Validator client"] -->|"TLS"| LB["Load balancer (TCP passthrough)"]
  VC2["Validator client"] -->|"TLS"| LB
  LB -->|"same TLS session"| S1["Signer 1"]
  LB -->|"same TLS session"| S2["Signer 2"]
  LB -->|"same TLS session"| S3["Signer N"]
  S1 --> DB["Slashing store"]
  S2 --> DB
  S3 --> DB
```

- All signers load the same bundles: same keys, same store, same TLS certificate.
- Nitro: the load balancer targets the parent instance; the forwarder passes bytes to the enclave (05).

## Products

Not verified against provider docs.

| Provider | Use | Do not use |
| --- | --- | --- |
| AWS | Network Load Balancer, TCP listener | Application Load Balancer; NLB with TLS listener |
| GCP | Passthrough Network Load Balancer; proxy Network Load Balancer in TCP mode | Application Load Balancer; proxy NLB in SSL mode |
| Azure | Azure Load Balancer (Standard) | Application Gateway; Front Door |
| Self-hosted | HAProxy `mode tcp`, nginx `stream`, Envoy TCP proxy | Any HTTP mode |

## Settings

| Setting | Value | Reason |
| --- | --- | --- |
| Listener | TCP 443 (or any port) | |
| Target | TCP, signer `--port` (default 9000) | |
| Health check | TCP connect on the API port | Port is open only in `Ready` (06). Works with mTLS; the checker has no client certificate. |
| Health check, no mTLS | Optionally HTTPS `GET /upcheck`, expect `200` | Checker must not verify the certificate name |
| Interval / threshold | 5 s / 2 failures | Failover inside one slot (12 s) |
| Algorithm | Any | Signers are stateless |
| Stickiness | Off | Not needed |
| Proxy protocol | Off | Signer does not parse it |
| Deregistration delay | ≥ 5 s | Signer drains in-flight requests ≤ 5 s on stop (06) |
| Idle timeout | Provider default | Validator client reconnects; no session state |
| Zones | ≥ 2, cross-zone on | Zone failure |

Signer side: `--host 0.0.0.0` (or the instance's private address) so the load balancer can reach it.

## Certificate

- One certificate for all signers, from the TLS bundle (04, `remote-signer bundle tls`).
- SAN = the name validator clients connect to: the load balancer DNS name or a CNAME to it.
- Provider-managed load balancer certificates are not used; nothing terminates TLS there.
- Rotation: new TLS bundle → restart signers one at a time. The load balancer removes each while it restarts.

## Client authentication

`api.clientCa` in the bundle → mTLS, verified in the signer. Passes through the load balancer unchanged.

Network restrictions on the load balancer (security groups, firewall rules, private-only) are defence in depth. They are set by the operator, who is untrusted (D1).

## Behaviour

| Event | Result |
| --- | --- |
| Signer stops or crashes | Health check fails; removed after `interval × threshold`. In-flight requests fail; validator client retries. |
| Retry lands on another signer | Same request → same signature (03, rule: identical re-sign). Different data for the same duty → `412`. |
| Two validator clients, two signers, same duty | One store write wins; the other signer returns the same signature or `412` (03) |
| Store unreachable | Every signer returns `500`. The load balancer cannot help; the store is the shared dependency. |
| Rolling upgrade | One signer at a time; capacity N-1 |
| Zone failure | Remaining zones serve; store must survive the zone loss |

Multi-region: allowed only if the store keeps linearizable per-key compare-and-swap across regions (01).

## Capacity

- Load is small: ~31 attestations per slot per 1000 keys (03).
- N = 2 covers single-signer failure. N = 3 covers failure during a rolling upgrade.
- More signers add availability, not throughput.

## Without a load balancer

Client-side failover: the validator client holds several signer URLs and tries the next on error or timeout. The HA validator does this natively. Each signer then needs a certificate valid for its own name (one certificate with several SANs works).

## Open questions

| # | Question |
| --- | --- |
| 1 | Exempt `/upcheck` from mTLS so HTTPS health checks work with `clientCa` set? **No: TCP check is sufficient.** |
| 2 | Deeper health signal (store reachable) on `/healthcheck` for alerting only, not for load balancer removal? **Yes.** |
