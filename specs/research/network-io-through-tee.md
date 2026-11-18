# Network I/O through `TeePlatform`

Research for the rule in [05](../remote-signer/05-tee.md): _"All signer network I/O goes through `TeePlatform`. No direct `net`, `fetch` or cloud SDK transport elsewhere."_

Question: can every client the signer needs run over `platform.dial` / `platform.listen` (a raw `Duplex`, TLS layered inside the signer), on every platform, and where is that required at all?

Checked 2026-11-18. Node v24.22.1. Every claim below is either **Proved** (a script was run this session, see [Test record](#test-record)), **Read** (library source or official documentation fetched this session, see [Sources](#sources)), or **Unverified** (listed in [Open items](#open-items)).

## Verdicts

| # | Subject | Verdict | Basis |
| --- | --- | --- | --- |
| 1 | TLS client over an arbitrary `Duplex` | Works: `tls.connect({socket})` | Proved, Read |
| 2 | HTTPS / HTTP server fed `Duplex` connections | Works: `server.emit("connection", duplex)` | Proved, Read |
| 3 | fastify on such a server | Works: `serverFactory`, server never `listen()`s | Proved |
| 4 | `https.Agent` / `http.Agent` with an async dial | Works: `createConnection(options, cb)` | Proved, Read |
| 5 | undici / `fetch` | Works: `Agent({connect})`. Do not mix npm undici with Node's built-in `fetch`. | Proved |
| 6 | AWS SDK v3: S3, DynamoDB, KMS (with `Recipient`), Secrets Manager | Works: `requestHandler: new NodeHttpHandler({httpsAgent, httpAgent})` | Proved |
| 7 | AWS credential providers (IMDS, container, default chain) | **Do not work**: they open their own connections and ignore `requestHandler`. Replace with a 40-line IMDSv2 client over `dial`. | Proved, Read |
| 8 | `pg` 8.23.1 | Works: `stream` factory + `ssl`. TLS upgrade and name check run inside. | Proved, Read |
| 9 | GCP REST clients (`gaxios`, `google-auth-library`, `@google-cloud/storage`) | Works: `transporter` with `agent` | Proved |
| 10 | GCP generated clients (`@google-cloud/kms`, `secret-manager`) | REST mode only, and only with a custom `fetchImplementation`: `google-gax` overrides the agent. gRPC mode does not work. | Proved, Read |
| 11 | `@grpc/grpc-js` 1.14.7 | **No dial hook.** Works with an in-process unix-socket bridge; TLS and name check stay in grpc-js. | Proved, Read |
| 12 | GCP metadata server via `gcp-metadata` | **Does not work**: ignores the transporter. Own client needed. | Proved, Read |
| 13 | Azure: Key Vault (Secure Key Release), `ManagedIdentityCredential` (IMDS) | Works: `httpClient` client option | Proved |
| 14 | Azure Blob | Works, but only through an internal field or a legacy-shaped client | Proved, Read |
| 15 | One loopback HTTP proxy inside the TEE instead of per-client transports | Rejected: not zero-config (AWS and Azure build their own agents), does not cover `pg`, adds an HTTP proxy parser to the trusted code | Proved |
| 16 | Where a dial shim is required | **Nitro only.** GCP Confidential Space, Azure confidential containers / VMs and bare-metal SEV-SNP / TDX guests have a normal network interface. | Read |
| 17 | PR #2 store backends | **No change needed.** Stores take an already-built client. The transport is built by the application. | Read, Proved |
| 18 | UDP over vsock (NTS, 08 O7) | Not available: virtio-vsock has no datagram support. Datagrams must be framed over a stream by the forwarder. | Read |

Net result: the rule in 05 is implementable for everything the signer uses today (AWS, Postgres, fastify). Two corrections to the specs are required: stock credential providers must never be used, and the rule needs a test that enforces it.

## Method

A two-process harness reproduces the Nitro topology without Nitro hardware.

```mermaid
graph LR
  subgraph IN["inside.mjs (stands in for the TEE)"]
    C["Client under test"] --> D["dial() / listen()"]
  end
  subgraph OUT["outside.mjs (untrusted)"]
    F["Forwarder"] --> S["Fake cloud HTTPS endpoint"]
    F --> M["Fake metadata service (plain HTTP)"]
    F --> P["TLS front + PGlite (PostgreSQL 18.6)"]
  end
  D <-->|"unix socket (stands in for vsock)"| F
```

| Property | How the harness enforces it |
| --- | --- |
| Only one way out | Inside process patches `net.Socket.prototype.connect` and `dns.lookup` / `resolve*`. Any TCP connect or DNS lookup is recorded as a leak and fails the check. |
| Stream is not a `net.Socket` | `dial()` and `listen()` hand out a plain `stream.Duplex` wrapper with no socket methods. |
| Name resolution is outside | Clients use real service host names (no endpoint override). The forwarder alone maps host to address. |
| TLS ends inside | The inside process trusts one test CA. The fake services hold a certificate for the real host names. A host name not in the certificate must fail inside. |
| Protocol | The 05 forwarder handshake: one line `<verb> <host> <port>\n`, reply `OK\n` or `ERR <msg>\n`, then raw bytes. |

Not reproduced: a real vsock, real cloud endpoints, a real PostgreSQL server process. See [Open items](#open-items).

## 1. Node primitives

| Primitive | Verdict | Evidence |
| --- | --- | --- |
| `tls.connect({socket: duplex, servername, ca})` | Works | Node docs: _"Typically, this is an instance of `net.Socket`, but any `Duplex` stream is allowed."_ `host` / `port` are then used _"for certificate validation"_ only. Proved by every HTTPS test below. |
| `new tls.TLSSocket(duplex, {isServer: true})` | Works server side only | Node docs: _"On the server side, any `Duplex` stream. On the client side, any instance of `net.Socket` (for generic `Duplex` stream support on the client side, `tls.connect()` must be used)."_ |
| `httpsServer.emit("connection", duplex)` | Works | Node docs (`tls.Server` `'connection'`): _"This event can also be explicitly emitted by users to inject connections into the TLS server. In that case, any `Duplex` stream can be passed."_ Proved (T2). |
| `httpServer.emit("connection", duplex)` | Works | Node docs (`http.Server` `'connection'`): same sentence. Proved (T8). |
| fastify 5.12.8 `serverFactory` | Works | Factory returns `https.createServer({cert, key}, handler)`; `app.ready()`; never `listen()`. Connections injected with `emit`. Proved (T2): GET, POST, keep-alive reuse, 50 parallel connections, `app.close()`. |
| `Agent.createConnection(options, cb)` with an async dial | Works | Node docs: the callback form exists for _"asynchronous operations"_, signature `(err, stream)`, stream typed `stream.Duplex`. Proved (T1, T4): dial, then `tls.connect`, then `cb(null, tlsSocket)` on `secureConnect`. |
| Keep-alive on such an agent | Works | Proved (T1): 45 requests used 23 dials (20 sequential requests reused one connection; 20 parallel requests opened their own). |
| undici 8.12.4 `Agent({connect: (opts, cb) => …})` with `undici.fetch` | Works | Proved (T4), HTTPS and plain HTTP. |
| Node built-in `fetch` + `setGlobalDispatcher` from npm undici | Works | Proved (T4). |
| Node built-in `fetch(url, {dispatcher})` with an npm undici 8 `Agent` | **Fails** (`fetch failed`, no leak) | Proved (T4). Node 24.22.1 bundles undici 7.30.1. Cause not investigated. |

Consequences for the server side:

- `request.socket.remoteAddress` is `undefined` on an injected stream (T8). The signer cannot see client addresses; no per-address logic is possible. On Nitro the forwarder is the only peer anyway.
- The HTTP server does not own the listener. Shutdown must close the `Listener` first, then the server (06 Lifecycle).

## 2. AWS

Versions: `@aws-sdk/client-s3` and `client-dynamodb` 3.1169.0 (pinned in PR #2), `client-kms` and `client-secrets-manager` 3.1171.0, `@smithy/node-http-handler` 4.14.2, `@smithy/credential-provider-imds` 4.5.2, `@aws-sdk/credential-provider-node` 3.972.97, `@aws-sdk/credential-provider-http` 3.972.86, `@aws-sdk/core` 3.981.0.

### Service clients

| Client | Operation tested | Verdict |
| --- | --- | --- |
| S3 | `GetObject`, `PutObject` with `IfNoneMatch: "*"` | Works (T1) |
| DynamoDB | `GetItem` with `ConsistentRead` | Works (T1) |
| KMS | `Decrypt` with `Recipient: {AttestationDocument, KeyEncryptionAlgorithm: "RSAES_OAEP_SHA_256"}` | Works (T1). The request carried the 4321-byte document; the response `CiphertextForRecipient` was returned to the caller and `Plaintext` was absent. |
| Secrets Manager | `GetSecretValue` | Works (T1) |

How: `requestHandler: new NodeHttpHandler({httpsAgent, httpAgent})`. `NodeHttpHandler` uses the given agents as they are when they are `Agent` instances (`node-http-handler.js`: `httpsAgent instanceof node_https.Agent || typeof httpsAgent?.destroy === "function"`), and passes them to `https.request`.

KMS `Recipient`: the AWS API reference states the parameter _"supports the AWS Nitro Enclaves SDK or any AWS SDK for AWS Nitro Enclaves"_. No Nitro-specific SDK is needed for the request. The response is a CMS envelope the signer must decrypt itself (04, `aws-kms-nitro` step 4); that code is not covered here.

A wrong host name fails inside the signer: an S3 request for `eu-west-1`, routed by the forwarder to a server holding a `us-east-1` certificate, was rejected with `Hostname/IP does not match certificate's altnames` (T1).

### Credential providers

| Provider | Transport it uses | Verdict |
| --- | --- | --- |
| `fromInstanceMetadata` (IMDS) | `node:http` `request()` directly, default global agent. No agent or handler option. (`remoteProvider/httpRequest.js`) | Ignores `requestHandler`. Proved (T1): it attempted a direct TCP connect to `169.254.169.254:80`. |
| `fromContainerMetadata` | Same `httpRequest` | Same |
| `fromHttp` (container credentials) | Its own `NodeHttpHandler.create(...)` (`fromHttp/fromHttp.js`) | Ignores `requestHandler` |
| Default chain (`credential-provider-node`) | Ends in the three above (`remoteProvider.js`) | Ignores `requestHandler` |

Fix: pass `credentials` explicitly on every client. For instance-role credentials, an own IMDSv2 client over `dial` (PUT token, GET role name, GET credentials; plain HTTP). Proved (T1): a `KMSClient` given that function as `credentials` signed its request with the access key the fake metadata service issued.

The store clients do not need this: store credentials are static keys from the bundle (D4, Q8).

### Clock (SigV4)

- The SDK signs with `Date.now() + systemClockOffset` (`getSkewCorrectedDate`).
- It recomputes `systemClockOffset` from the `Date` header of every response, success or error (`AwsSdkSigV4Signer.successHandler` / `errorHandler`, `getUpdatedSystemClockOffset`).
- `systemClockOffset` is also a client config option.

Interaction with [08](../remote-signer/08-clock.md): a wrong local clock makes AWS reject the first request; it cannot cause a wrong signature decision, because the time bound uses the store's time, not the SDK's. Whether the SDK retries by itself after correcting the offset was not tested.

## 3. Postgres

`pg` 8.23.1 (pinned in PR #2), `pg-pool` 3.14.0.

| Point | Finding | Source |
| --- | --- | --- |
| Custom transport | `config.stream`: a stream, or a function returning one. `Connection` uses it instead of `new net.Socket()`. | `pg/lib/connection.js` constructor |
| What `pg` calls on it | `setNoDelay`, `connect(port, host)`, `setKeepAlive`, `ref`, `unref`, `write`, `end`, `destroy`; listens for `connect`, `data`, `error`, `close` | `connection.js` |
| TLS upgrade | After the server answers `S` to `SSLRequest`, `pg` calls `tls.connect({socket: stream, host, servername, ...ssl})`. TLS and the name check run in the signer. | `connection.js` `upgradeToSSL`, `stream.js` `getSecureStream` |
| Pooling | `pg-pool` builds each client with `new this.Client(this.options)`, so a `stream` **function** yields one stream per connection. A stream **object** must not be used with a pool. | `pg-pool/index.js` |

Proved (T3) against PGlite 0.5.16 (reports `PostgreSQL 18.6`), behind a front that performs the `SSLRequest` upgrade:

| Check | Result |
| --- | --- |
| Connect, TLS upgrade, query | TLSv1.3 session; `clock_timestamp()` and `pg_is_in_recovery()` returned |
| PR #2 statements: `CREATE TABLE`, conditional `INSERT … ON CONFLICT DO NOTHING RETURNING`, conditional `UPDATE … WHERE version = $3 RETURNING` | insert 1 row, duplicate insert 0 rows, update to version 2, stale update 0 rows |
| Host name not in the server certificate | Connection fails |
| `ssl: false` against a server that requires TLS | Connection fails |

Required configuration: `ssl: {ca, rejectUnauthorized: true}` with the server's real host name as `host`. `ssl: false` and `rejectUnauthorized: false` must be refused by the application: either would put store traffic in the forwarder's hands.

Not covered: SCRAM channel binding (`SCRAM-SHA-256-PLUS`) over a custom stream; PGlite serves one connection at a time, so real pool concurrency was not exercised.

## 4. GCP

Versions: `gaxios` 8.3.3, `google-auth-library` 11.3.4, `gcp-metadata` 9.2.3, `google-gax` 6.17.0, `@grpc/grpc-js` 1.14.7, `@google-cloud/kms` 6.3.0, `@google-cloud/secret-manager` 8.0.0, `@google-cloud/storage` 9.0.0, `@google-cloud/firestore` 9.4.1, `@google-cloud/spanner` 9.1.0.

| Client | Verdict | Evidence |
| --- | --- | --- |
| `gaxios` | Works: `agent` option | `gaxios.js`: _"use the user-provided agent"_. Proved (T5). |
| `google-auth-library` clients | Works: `transporter: new Gaxios({agent})` | `authclient.js`: `this.transporter = opts.transporter ?? new Gaxios(opts.transporterOptions)`. Proved (T5) through `@google-cloud/storage`. |
| `@google-cloud/storage` | Works with such an auth client | Proved (T5): object download. |
| `@google-cloud/kms`, `@google-cloud/secret-manager`, REST mode (`fallback: true`) | Works **only** with `transporter: new Gaxios({fetchImplementation})` where the function drops the `agent` it is given and uses an own dispatcher | `google-gax` `fallbackServiceStub.js` sets `agent: agentOption` (its own keep-alive agent) on every request, overriding the transporter's agent. Proved (T5): with `agent` only, the client connected directly to the real endpoint. Proved (T5b): with `fetchImplementation`, `decrypt` and `accessSecretVersion` ran over `dial`. |
| Same clients, default gRPC mode | Does not work | Proved (T5): direct TCP connect. |
| `@grpc/grpc-js` | No hook to supply a connection | `transport.js` `tcpConnect`: `net.connect(address)`; the only alternatives are an HTTP `CONNECT` proxy (`http_proxy.js`) and `unix:` targets. |
| `@grpc/grpc-js` via unix-socket bridge | Works | Client target `unix:<path>`; an in-process `net.Server` on that path pipes to `dial()`; channel options `grpc.ssl_target_name_override` and `grpc.default_authority` set the real host name. Proved (T5): call succeeded; a name not in the certificate failed with `ERR_TLS_CERT_ALTNAME_INVALID`. |
| `gcp-metadata` (used by `google-auth-library` `Compute`) | Does not work | Calls the module-level `gaxios.request` with no agent (`gcp-metadata/build/src/index.js`). Proved (T5): direct connect to `169.254.169.254:80` although the auth client had a transporter with an agent. |
| Firestore | REST available: `preferRest` setting | `firestore.d.ts`. Not tested. |
| Spanner | gRPC only as far as its type declarations show | No REST option found in `index.d.ts`. Unverified beyond that. Would need the bridge. |
| Cloud SQL (PostgreSQL) | Same as section 3 | `pg` |

Confidential Space attestation is not a network call from the workload: the workload requests a token from the launcher over the unix socket `/run/container_launcher/teeserver.sock` (Google documentation). `TeePlatform.attest` there is local I/O.

## 5. Azure

Versions: `@azure/core-rest-pipeline` 1.25.1, `@typespec/ts-http-runtime` 0.3.11, `@azure/core-client` 1.11.2, `@azure/identity` 4.14.1, `@azure/keyvault-keys` 4.10.2, `@azure/storage-blob` 12.34.0, `@azure/core-http-compat` 2.5.0, `@azure/cosmos` 4.10.2.

| Client | Verdict | Evidence |
| --- | --- | --- |
| Pipeline in general | Works: client option `httpClient`; a wrapper sets `request.agent` and delegates to `createDefaultHttpClient()` | `nodeHttpClient.js`: `const agent = request.agent ?? this.getOrCreateAgent(...)`. `core-client` `interfaces.d.ts`: `httpClient?: HttpClient`. |
| `@azure/keyvault-keys` `releaseKey` (Secure Key Release) | Works | Proved (T6), including the 401 challenge round trip. |
| `@azure/identity` `ManagedIdentityCredential` (IMDS, plain HTTP) | Works | `managedIdentityCredential/index.js` passes its `IdentityClient` to MSAL as `networkClient`, so MSAL traffic uses the pipeline. Proved (T6). |
| `@azure/storage-blob` | Works through `pipeline._coreHttpClient` (internal field). The public `httpClient` option expects the legacy request shape and is converted by `convertHttpClient`. | `storage-blob` `Pipeline.js`. Proved (T6b) with the internal field. A modern `HttpClient` passed as `httpClient` fails (`request.headers.toJSON is not a function`, T6). |
| `@azure/cosmos` | Options `agent` and `httpClient` exist | `CosmosClientOptions.d.ts`. Not tested. |
| Azure Database for PostgreSQL | Same as section 3 | `pg` |

## 6. Where a shim is required

| Platform | Network inside the TEE | Shim needed | Source |
| --- | --- | --- | --- |
| AWS Nitro Enclaves | None. _"They provide only secure local socket connectivity with their parent instance. They have no persistent storage, interactive access, or external networking."_ | **Yes** | AWS Nitro Enclaves user guide |
| GCP Confidential Space | A Confidential VM on Compute Engine with ordinary networking. The workload operator manages _"Compute Engine instances, disks, and networking rules"_. All inbound ports are blocked by default; the image opens them with `EXPOSE`, which changes the image digest. | No | Google Confidential Space documentation |
| Azure confidential containers (ACI) | A container group with an IP address and ports (the deployment tutorial's template sets `ipAddress.type: "Public"` and `ports`). | No | Microsoft Learn |
| Azure confidential VMs | An Azure VM. Networking was not examined beyond the overview page (N9). | No (expected) | Microsoft Learn |
| Bare-metal SEV-SNP / TDX guest | A guest network device supplied by the host. The Linux confidential-computing threat model adds the host and its VMM to the attackers the kernel already assumes, which include those on external networks. | No | docs.kernel.org `snp-tdx-threat-model` |
| `none`, `mock` | Host network / unix sockets | `mock` only, to test the Nitro path | 05 |

AWS also offers attestation without enclaves: EC2 instance attestation with NitroTPM and Attestable AMIs, where KMS accepts an attestation document from an ordinary instance (KMS `Decrypt` reference: _"`Decrypt` also supports AWS Nitro Enclaves and NitroTPM"_). Such an instance has ordinary networking. Its trust model was not evaluated here.

### Is routing through `TeePlatform` worth it where no shim is needed?

On native-network platforms `dial` is `net.connect` and the shim buys no confidentiality: TLS already ends in the signer. It is still worth keeping, for three reasons:

| Reason | Detail |
| --- | --- |
| One code path | The Nitro transport is then exercised by every test and by every non-Nitro deployment. A leak on Nitro is otherwise found only on hardware. |
| Explicit trust inputs | The same constructors force `ca`, server name and `credentials` to be passed explicitly. Defaults (system CA store, default credential chain, `rejectUnauthorized: false`) are where store traffic would silently lose its protection. |
| Cost is already paid | For AWS and Postgres the transport is two agents and one stream factory. |

Limit of the rule: for GCP and Azure it should apply to what the signer itself calls. Their key-release paths are a handful of HTTPS calls; implementing those directly on the shared agent is smaller than making each vendor SDK (and its credential library) obey a transport. Sections 4 and 5 record what the SDKs can do if that choice changes.

## 7. Nitro: alternatives to per-client transports

| Approach | What it is | Code added inside the TEE | Clients to adapt | Used by |
| --- | --- | --- | --- | --- |
| A. Per-client transport over `dial` (05 as written) | Agents / stream factory built on one vsock connect per connection | vsock connect + one-line handshake | AWS SDK, `pg`, own IMDS client | — |
| B. Fixed port map | One vsock port per destination; forwarder maps it to one `host:port` | vsock connect | Same as A, plus endpoint override per client | AWS `vsock-proxy` (parent side; resolves DNS and checks a YAML allowlist), `kmstool` |
| C. Loopback TCP shims | In-enclave listeners on `127.0.0.1` that pipe to vsock; clients use endpoint overrides | A second process or thread per destination | Endpoint overrides; TLS name must still be the real name | QuorumOS bridge (inbound: vsock to localhost TCP), Marlin Oyster `tcp-proxy`, `socat` |
| D. Loopback HTTP proxy | One in-enclave HTTP proxy (`CONNECT` + absolute-form) bridging to `dial`; clients pointed at it by proxy settings | HTTP proxy request parser | Each client's proxy setting; `pg` has none | — |
| E. Userspace network stack | TAP device in the enclave, IP packets tunnelled over vsock to a user-mode NAT on the parent; in-enclave DNS | TCP/IP stack or tunnel daemon, DNS client | None | nitriding (`gvisor-tap-vsock` v0.8.1), Marlin Oyster `raw-proxy`, Evervault (in-enclave DNS proxy on port 53 and egress proxy on port 4444, allowlist enforced on both sides) |

Security comparison. In every approach TLS ends in the signer and the forwarder sees ciphertext, so confidentiality and integrity of traffic are equal. They differ in what runs inside the measured image and in how failures behave:

| | A | B | C | D | E |
| --- | --- | --- | --- | --- | --- |
| Extra parsers of untrusted input in the TEE | None | None | None | HTTP proxy requests (from local clients only) | IP / TCP / DNS from the forwarder |
| Extra processes in the TEE | 0 | 0 | ≥ 1 | 0 | ≥ 1 |
| Works for `pg` | Yes | Yes | Yes | No | Yes |
| A client that ignores the configuration | Fails: no network | Fails: no network | Fails: no network | Fails: no network | **Succeeds silently** |
| Egress allowlist enforced inside the TEE | Possible (in `dial`) | Implicit (fixed map) | Implicit | Possible | Needs a packet filter |
| Stock credential providers work | No | No | With overrides | Partly (see below) | Yes |

Approach D was tested (T7) because it looks like it removes all per-client work. It does not:

| Client, pointed at the loopback proxy | Result |
| --- | --- |
| AWS `fromInstanceMetadata`, via `http.setGlobalProxyFromEnv` | Works (uses the global agent) |
| `google-auth-library` `Compute` | Works (global agent) |
| AWS `S3Client` with `requestHandler: {httpsAgent: {proxyEnv}}` | Works |
| AWS `KMSClient` with no handler option | **Bypasses the proxy**: the SDK builds its own agent |
| `@azure/storage-blob` with no client option | **Bypasses the proxy** |

Node's built-in proxy support is also marked _"Stability: 1.1 - Active development"_.

Recommendation: **A**, as 05 already specifies. It adds the least code to the measured image, no client can reach the network by accident, and it is proved for every client the signer uses. E is the only approach where an unadapted client keeps working, which is exactly why it is unsuitable: a dependency that phones home would succeed.

## 8. DNS, CA roots, metadata services, UDP

### DNS

- The signer never resolves names. `dial(host, port)` sends the name; the forwarder resolves it (AWS `vsock-proxy` does the same on the parent).
- An untrusted resolver can only (a) deny service, or (b) connect the signer to a server that then fails the TLS handshake. Proved: every test ran with DNS patched to fail inside, and wrong-name connections were rejected (T1, T3, T5).
- Requirement that makes this safe: the name the signer verifies must come from trusted input. Store host: from the bundle. KMS host: derived from the bundle header region, which is untrusted, but a different region or key only yields a key the attacker already controls (04).

### CA roots

| Fact | Source |
| --- | --- |
| Node's default trust is the Mozilla CA store compiled into the Node binary, so it is part of the measured image. | Node CLI docs: _"The bundled CA store, as supplied by Node.js, is a snapshot of Mozilla CA store"_ |
| An explicit `ca` option **replaces** the default list for that connection. | Node `tls` docs: _"the default list would be completely replaced (instead of being concatenated)"_ |

Recommendation: pass `ca` explicitly per destination (a constant in the image), so the trusted set is small and does not depend on the default store or on environment variables such as `NODE_EXTRA_CA_CERTS`.

- Trust roots, not leaf or intermediate certificates. Amazon Trust Services: _"doesn't recommend or support pinning"_, and for custom trust stores _"we recommend that all five of the above roots be included"_ (Amazon Root CA 1–4, Starfield Services Root Certificate Authority - G2).
- RDS publishes its own certificate bundles per region (AWS documentation).
- Whether every AWS endpoint the signer calls chains to those roots was not checked; the root list per destination is an open item (N6).

### Metadata services

| Service | Transport | Reachable from | Notes |
| --- | --- | --- | --- |
| AWS IMDS `169.254.169.254` | Plain HTTP | Parent instance only; from the enclave through the forwarder | AWS's own sample (`kmstool`) has the parent fetch credentials and pass them into the enclave |
| GCE metadata server | Plain HTTP | The Confidential VM directly | |
| Azure IMDS | Plain HTTP | The container group / VM directly | |

What an untrusted AWS IMDS path can do on Nitro: hand the signer credentials of the forwarder's choosing. That gains nothing:

- These credentials authorise only `kms:Decrypt` and the bundle fetch. They are _"not secret from the operator; useless without the attestation"_ (04).
- KMS returns the data key encrypted to the key in the attestation document, whichever principal asks.
- A different principal or bundle only lets the operator boot the signer with a bundle the operator made, which the bundle header already allows (04).
- Hard requirement: **store credentials never come from a metadata service.** They come from the bundle (D4). A forged store credential would point the signer at an attacker's store.

Simplification available: KMS and the secret source are used only at boot, so the forwarder could pass instance-role credentials in `LaunchConfig`, as `kmstool` does. No IMDS path through the forwarder would then be needed. Either works; this is a decision, listed below.

### UDP

- The kernel AWS's bootstrap repository builds (Linux 6.6.79) has `CONFIG_VIRTIO_VSOCKETS=y`. The blobs shipped with `nitro-cli` v1.5.3 are older: Linux 4.14.256 ([05a](../remote-signer/05a-tee-aws.md)).
- virtio-vsock has no datagram support: in Linux 4.14, 6.6 and 6.12, `virtio_transport_dgram_allow` returns `false` and `virtio_transport_dgram_enqueue` returns `-EOPNOTSUPP`. The man page: datagram availability _"is dependent on the underlying hypervisor"_.
- Therefore NTS (08 O7) on Nitro needs a datagram relay in the forwarder: datagrams framed (length-prefixed) over a vsock stream. NTS key establishment is TCP + TLS and fits `dial` as is. The NTP packets are authenticated by NTS, so an untrusted relay can delay or drop them but not forge them.
- Native-network platforms use `node:dgram` directly.

## 9. Impact

### PR #2 (store backends)

| File | Change needed |
| --- | --- |
| `slashingStore/stores/{s3,dynamodb}.ts`, `historyStore/stores/{s3,dynamodb}.ts`, `util/{s3,dynamodb,aws}.ts` | None. `S3StoreOptions.client` / `DynamoDbStoreOptions.client` take a client the application built. `captureResponseHeaders` and the `Date` header read work unchanged over the custom agent (T1 returned response metadata normally). |
| `slashingStore/stores/postgres.ts`, `historyStore/stores/postgres.ts`, `util/postgres.ts` | None. `PgQueryable` is satisfied by a `pg.Pool` built with a `stream` factory. The PR's SQL ran on PostgreSQL 18.6 (T3). |

The earlier concern that the backends use the SDK and driver transports directly does not hold: they never open a connection themselves.

### Specs

| Spec | Change |
| --- | --- |
| 05 Rules | Add: default credential chains and vendor metadata clients are forbidden; every cloud client gets explicit `credentials`. Add: the rule is enforced by a test (below). |
| 05 Forwarder | Outbound handshake confirmed as designed. Add a datagram relay only if NTS is adopted (08). |
| 04 Key release | _"from the instance metadata service through `platform.dial`"_ holds only with an own IMDSv2 client. Or switch to credentials in `LaunchConfig`. |
| 04 / 03 | State that the store TLS configuration must verify the server (`ca`, real host name) and that an unverified or plaintext store connection is refused at boot. |
| 06 Server | fastify with `serverFactory`, never `listen()`; connections from `platform.listen`; the application closes the listener. No client address is available. |

### Recommended design

`TeePlatform` (05) stays as it is. The application adds one module that turns a platform into the transports clients accept:

```ts
import type {Agent as HttpAgent, Server as HttpServer} from "node:http";
import type {Agent as HttpsAgent, Server as HttpsServer} from "node:https";
import type {Duplex} from "node:stream";
import type {TLSSocket} from "node:tls";

interface TlsTarget {
  /** Name verified against the certificate. From trusted input (bundle), never from flags. */
  host: string;
  port: number;
  /** PEM roots for this destination. Replaces the default store. */
  ca: string | string[];
}

interface Transport {
  /** TLS session ended in the signer, over `platform.dial` */
  connectTls(target: TlsTarget): Promise<TLSSocket>;
  /** For AWS `NodeHttpHandler`, Azure `request.agent`, `gaxios` */
  httpsAgent(ca: string | string[]): HttpsAgent;
  /** Plaintext; metadata services only */
  httpAgent(): HttpAgent;
  /** For `pg`: `{stream: transport.pgStream(), ssl: {ca}, host}` */
  pgStream(): () => Duplex;
  /** Feed `listener.connections` into a server that never listens itself */
  serve(server: HttpServer | HttpsServer, listener: Listener): {close(): Promise<void>};
}

function createTransport(platform: TeePlatform): Transport;
```

Client construction, as proved:

| Client | Construction |
| --- | --- |
| AWS | `new S3Client({region, credentials, requestHandler: new NodeHttpHandler({httpsAgent, httpAgent})})`. `credentials` always explicit. |
| Postgres | `new pg.Pool({host, port, stream: transport.pgStream(), ssl: {ca, rejectUnauthorized: true}, …})` |
| API server | `Fastify({serverFactory: (h) => (server = https.createServer(tlsOptions, h))})`, `await app.ready()`, `transport.serve(server, listener)` |
| Metrics | `transport.serve(http.createServer(handler), metricsListener)` |
| Instance-role credentials | Own IMDSv2 client on `transport.httpAgent()` |

Enforcement: a test helper that patches `net.Socket.prototype.connect` and the `dns` functions and fails on any use, applied to the `mock`-platform test suite. This is the leak detector used for this research; it caught every bypass listed above. On Nitro a bypass also fails by itself, because the enclave has no network.

`@smithy/node-http-handler` becomes a direct dependency of `@chainsafe/remote-signer`. `pg` is a `devDependency` of `@lodestar/signer` today; the application declares it.

## Test record

Scripts: `/private/tmp/claude-501/-Users-matthewkeil-dev-chainsafe-high-availability-validator/4ca66d23-69d2-43ba-8ea2-db7325ab48ca/scratchpad/netio/deps/` (`inside.mjs`, `outside.mjs`, `t1` … `t8`). The directory is session-temporary; porting the harness into the repository is an open item.

| Test | Subject | Result |
| --- | --- | --- |
| T1 `t1-aws.mjs` | S3 get / conditional put, DynamoDB get, KMS decrypt with `Recipient`, Secrets Manager get, 40 requests on a keep-alive agent | Pass, 0 leaks |
| T1 | Stock `fromInstanceMetadata()` | Leak: direct connect to `169.254.169.254:80` |
| T1 | Own IMDSv2 client feeding `KMSClient.credentials` | Pass, 0 leaks; request signed with the issued key |
| T1 | S3 host name absent from the server certificate | Rejected inside |
| T2 `t2-server.mjs` | fastify over injected streams: GET, POST, keep-alive (1 connection for 3 requests), 50 parallel connections, plain HTTP to the TLS port rejected, `app.close()` | Pass, 0 leaks |
| T3 `t3-pg.mjs` | `pg` client and pool over `dial`, TLS upgrade, PR #2 SQL, wrong name, `ssl: false` | Pass / rejected as expected, 0 leaks |
| T4 `t4-fetch.mjs` | undici `Agent({connect})`, global dispatcher, `https.Agent.createConnection` callback | Pass, 0 leaks; per-call `dispatcher` on built-in `fetch` fails |
| T5 `t5-gcp.mjs` | `gaxios` agent; `@google-cloud/storage`; grpc-js unix-socket bridge and wrong name | Pass, 0 leaks |
| T5 | `Compute` (metadata) with transporter agent; `@google-cloud/kms` REST with agent only; same in gRPC mode | Leak (all three) |
| T5b `t5b-gcp.mjs` | `@google-cloud/kms` and `secret-manager`, REST mode, `fetchImplementation` | Pass, 0 leaks |
| T6 `t6-azure.mjs` | Key Vault `releaseKey`, `ManagedIdentityCredential` with `httpClient` | Pass, 0 leaks |
| T6 | Blob with a modern `httpClient` | Fails (legacy request shape); stock client leaks |
| T6b `t6b-azure.mjs` | Blob with `pipeline._coreHttpClient` | Pass, 0 leaks |
| T7 `t7-proxy.mjs` | Loopback HTTP proxy with stock clients | Mixed, see section 7 |
| T8 `t8-metrics.mjs` | Plain `http.Server` over an injected stream | Pass; `remoteAddress` undefined |

Side effect to know about: in T5, T6 and T7 the clients that bypassed the transport attempted connections to the real `cloudkms.googleapis.com`, `kms.us-east-1.amazonaws.com` and `myacct.blob.core.windows.net`. They carried placeholder tokens only and were rejected (HTTP 401 or TLS failure).

## Open items

| # | Item | How to close |
| --- | --- | --- |
| N1 | Real vsock inside an enclave. Node cannot adopt an `AF_VSOCK` descriptor (libuv `uv_guess_handle` accepts only `AF_INET`, `AF_INET6`, `AF_UNIX`), so the native module (branch `feat/nitro-native`, `@lodestar/native-nitro`) bridges each vsock connection to a unix socket pair and Node gets a `net.Socket`. Proved on Linux 6.10 over the kernel's vsock loopback transport, and TLS over the bridge in both directions. Not run on Nitro hardware. | Rerun T1–T3 on a Nitro instance with the native module as `dial` / `listen` |
| N2 | Real AWS endpoints: KMS `Decrypt` with a genuine attestation document and CMS decryption of `CiphertextForRecipient`; S3 / DynamoDB conditional writes; SDK behaviour with a wrong enclave clock (does it retry after correcting `systemClockOffset`?) | Test on hardware |
| N3 | Real PostgreSQL server: pool concurrency, SCRAM channel binding over a custom stream, RDS certificate names and bundle | Test against PostgreSQL / RDS |
| N4 | Latency cost of TLS over a non-socket `Duplex` on the signing path (two store round trips per slashable signature) | Benchmark on the `mock` platform against `none` |
| N5 | Credentials for KMS and the secret source on Nitro: own IMDSv2 client through the forwarder, or credentials passed in `LaunchConfig` | Decision |
| N6 | Root CA set per destination (AWS services, RDS, later GCP and Azure) and how it is updated | Collect from provider documentation; pin in the image |
| N7 | Datagram relay for NTS on Nitro; `TeePlatform` has no datagram method | Only if 08 adopts NTS (O7) |
| N8 | Port the harness and leak detector into `packages/remote-signer/test` as the `mock`-platform suite | Implementation |
| N9 | Unverified vendor facts: networking of Azure confidential VMs in detail; Anjuna's networking mechanism (its site states only that networking is provided); whether Azure confidential containers on ACI support virtual-network deployment; Spanner REST support; Firestore `preferRest` and Cosmos `agent` / `httpClient` under test; GCP and Azure clients against real endpoints | Vendor documentation or tests, only if those platforms are built |
| N10 | AWS NitroTPM instance attestation as a Nitro-enclave alternative with native networking | Separate evaluation of its trust model |
| N11 | Cause of the built-in `fetch` + npm undici `dispatcher` failure | Not needed if the signer uses `https.Agent` only |

## Sources

All fetched 2026-11-18.

Node.js v24:

- `tls` (`tls.connect` `socket`, `tls.TLSSocket`, `'connection'`, `ca`, bundled CA store): https://nodejs.org/docs/latest-v24.x/api/tls.html
- `http` (`agent.createConnection`, `'connection'`, built-in proxy support): https://nodejs.org/docs/latest-v24.x/api/http.html
- CLI (`NODE_EXTRA_CA_CERTS`, bundled CA store): https://nodejs.org/docs/latest-v24.x/api/cli.html
- `net`: https://nodejs.org/docs/latest-v24.x/api/net.html

Library source, read from the installed packages at the versions named in each section:

- `@smithy/node-http-handler` `dist-es/node-http-handler.js`
- `@smithy/credential-provider-imds` `dist-es/remoteProvider/httpRequest.js`, `fromInstanceMetadata.js`, `fromContainerMetadata.js`
- `@aws-sdk/credential-provider-http` `dist-es/fromHttp/fromHttp.js`; `@aws-sdk/credential-provider-node` `dist-es/remoteProvider.js`
- `@aws-sdk/core` `dist-es/submodules/httpAuthSchemes/aws_sdk/AwsSdkSigV4Signer.js` and `utils`
- `pg` `lib/connection.js`, `lib/stream.js`, `lib/client.js`; `pg-pool` `index.js`
- `gaxios` `build/cjs/src/gaxios.js`; `gcp-metadata` `build/src/index.js`; `google-auth-library` `build/src/auth/authclient.js`, `computeclient.js`; `google-gax` `build/src/fallbackServiceStub.js`
- `@grpc/grpc-js` `build/src/transport.js`, `http_proxy.js`
- `@typespec/ts-http-runtime` `dist/commonjs/nodeHttpClient.js`; `@azure/core-client` `interfaces.d.ts`; `@azure/identity` `credentials/managedIdentityCredential/index.js`; `@azure/storage-blob` `Pipeline.js`; `@azure/core-http-compat` `httpClientAdapter.js`; `@azure/cosmos` `CosmosClientOptions.d.ts`
- fastify `docs/Reference/Server.md`; undici `docs/docs/api/Client.md`

AWS:

- Nitro Enclaves overview: https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html
- Attestation with KMS: https://docs.aws.amazon.com/enclaves/latest/user/kms.html
- KMS `Decrypt` (`Recipient`, `CiphertextForRecipient`, NitroTPM): https://docs.aws.amazon.com/kms/latest/APIReference/API_Decrypt.html
- `vsock-proxy`: https://github.com/aws/aws-nitro-enclaves-cli/tree/main/vsock_proxy (`README.md`, `src/proxy.rs`)
- `kmstool`: https://github.com/aws/aws-nitro-enclaves-sdk-c/blob/main/docs/kmstool.md
- Enclave kernel and init: https://github.com/aws/aws-nitro-enclaves-sdk-bootstrap (`kernel/kernel.nix`, `kernel/microvm-kernel-config-x86_64`)
- SDK proxies: https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/node-configuring-proxies.html
- EC2 instance attestation: https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/nitrotpm-attestation.html
- RDS TLS: https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html
- Amazon Trust Services repository: https://www.amazontrust.com/repository/

GCP:

- Confidential Space overview: https://docs.cloud.google.com/confidential-computing/confidential-space/docs/confidential-space-overview
- Create and customize workloads (inbound ports): https://docs.cloud.google.com/confidential-computing/confidential-space/docs/create-customize-workloads
- Attestation token retrieval (launcher socket): https://docs.cloud.google.com/confidential-computing/confidential-space/docs/connect-external-resources

Azure:

- Confidential containers on ACI: https://learn.microsoft.com/en-us/azure/container-instances/container-instances-confidential-overview
- Deployment tutorial: https://learn.microsoft.com/en-us/azure/container-instances/container-instances-tutorial-deploy-confidential-containers-cce-arm
- Secure Key Release flow on ACI: https://learn.microsoft.com/en-us/azure/confidential-computing/skr-flow-confidential-containers-azure-container-instance
- Confidential VMs: https://learn.microsoft.com/en-us/azure/confidential-computing/confidential-vm-overview

Linux:

- `vsock(7)`: https://man7.org/linux/man-pages/man7/vsock.7.html
- virtio-vsock transport, v6.6 and v6.12: https://github.com/torvalds/linux/blob/v6.6/net/vmw_vsock/virtio_transport_common.c
- Confidential computing threat model: https://docs.kernel.org/security/snp-tdx-threat-model.html

Nitro networking projects:

- gvisor-tap-vsock: https://github.com/containers/gvisor-tap-vsock
- nitriding: https://github.com/brave/nitriding-daemon (`README.md`, `go.mod`)
- Evervault Enclaves: https://docs.evervault.com/primitives/enclaves, https://github.com/evervault/enclaves
- Marlin Oyster: https://github.com/marlinprotocol/oyster-monorepo (`networking/raw-proxy`, `networking/tcp-proxy`)
- Turnkey QuorumOS: https://github.com/tkhq/qos (`docs/networking.md`)
- Anjuna: https://docs.anjuna.io/nitro/latest/index.html
