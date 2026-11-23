# PostgreSQL store

Slashing protection and signing history in a PostgreSQL database instead of a local directory. Several signers can share one database: every signature is one conditional write, and only one of two conflicting writes succeeds.

Tested with PostgreSQL 17. The signer talks to the primary only and refuses a standby.

## Who does what

| Step | Who                    | Result                                                             |
| ---- | ---------------------- | ------------------------------------------------------------------ |
| 1    | Whoever builds bundles | A password, its verifier, and a bundle with the password           |
| 2    | Database administrator | A role made from the verifier, the tables, and the network binding |
| 3    | Whoever runs signers   | A signer started from the bundle                                   |

The administrator never sees the password. The signer never creates tables: it refuses to start on a database nobody prepared, so a wrong or empty database cannot quietly become a new slashing history for keys that have signed before.

## 1. Password, verifier, bundle

```bash
openssl rand -base64 32 | tr -d '\n=' | tr '+/' '-_' > db-password.txt
chmod 600 db-password.txt

remote-signer postgres scram-verifier --passwordFile db-password.txt --out db-password.scram

export REMOTE_SIGNER_PASSPHRASE='...'
remote-signer bundle create --out bundle.json --network hoodi \
  --importKeystores ./keystores --importKeystoresPassword ./password.txt \
  --store.type postgres --store.host 10.77.0.10 --store.database signer \
  --store.user signer --store.passwordFile db-password.txt \
  --store.tls.ca ./ca.crt
```

- The password is printable ASCII without spaces. It is read from a file; no flag takes it.
- `--store.tls.ca` turns TLS on and is the only certificate authority the signer trusts for the database. Without it the signer connects unencrypted, and only to a loopback address (or with `--dangerously-insecure`).
- The server certificate must name `--store.host`. If it names something else, give that name with `--store.tls.serverName`.
- Hand `db-password.scram` to the administrator. Treat it as a secret: it does not reveal the password, but it lets its holder pose as the database to the signer.

## 2. Role and tables

As the database owner, on the primary:

```bash
# Through stdin: a command-line argument would show in the process list
printf "CREATE ROLE signer LOGIN PASSWORD '%s';\n" "$(cat db-password.scram)" \
  | psql --set=ON_ERROR_STOP=1 --dbname=signer

remote-signer postgres init-sql --network hoodi --role signer \
  | psql --set=ON_ERROR_STOP=1 --dbname=signer
```

`init-sql` only prints SQL. It creates `slashing_records` and `signing_history`, grants the role `SELECT, INSERT, UPDATE` on the first and `SELECT, INSERT, DELETE` on the second, and writes the record that binds the database to the network. Running it again changes nothing.

For a custom network use `--genesisValidatorsRoot 0x...` or `--genesisStateFile genesis.ssz` instead of `--network`.

The server must accept the role with `scram-sha-256` in `pg_hba.conf` (`hostssl` when TLS is on). The signer refuses a server that asks for a cleartext or MD5 password.

## 3. Start

```bash
remote-signer start --bundle bundle.json
```

The log line `Remote signer starting` shows `store=postgres`, `storeEndpoint=<host>:<port>/<database>` and `storeTls=true`. With `--logLevel debug`, the line `PostgreSQL connection opened` shows `auth=SCRAM-SHA-256-PLUS` when the login is bound to the server certificate.

Behind a forwarder (`--tee mock`, `--tee nitro`) add the database to the forwarder's allowlist, exactly as host and port are written in the bundle:

```bash
remote-signer start --tee mock --bundle bundle.json --forward.allow 10.77.0.10:5432
```

## What the signer checks at start

| Check                                              | Message when it fails                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| TLS: certificate signed by the bundle's CA, name   | The TLS error, e.g. `does not match certificate's altnames`                                       |
| Login                                              | `password authentication failed for user ... (28P01)`                                             |
| `synchronous_commit` is `on` or `remote_apply`     | `PostgreSQL synchronous_commit is off`                                                            |
| `fsync` is `on`                                    | `PostgreSQL fsync is off`                                                                         |
| The server is the primary                          | `PostgreSQL server is a standby`                                                                  |
| Both tables exist                                  | `PostgreSQL store has no table ...`                                                               |
| The role has its six privileges                    | `The database role lacks privileges on the store: ...`                                            |
| The network binding exists and is for this network | `PostgreSQL store has no meta record`, `Store meta is bound to a different genesisValidatorsRoot` |

## While it runs

- If the database cannot be reached, each message that needs it fails with `500` and no signature. The signer keeps running and reconnects by itself.
- Stopping the signer flushes the signing history and closes its connections.

## Rules

- **Never restore an old backup of the database** while its keys are active, and never point a bundle with used keys at a fresh database. The signer would no longer know what it signed.
- A database administrator can read, change and delete the records. The signer cannot prevent that; it detects some rollbacks while it runs, none across a restart.
- Records are stored as readable JSON. They contain public keys, slots, epochs and signing roots, no secret keys.

## Testing against a throwaway server

```bash
docker run -d --name remote-signer-pg-test -p 127.0.0.1:55432:5432 \
  -e POSTGRES_PASSWORD=test-admin-password postgres:17-alpine

pnpm build
REMOTE_SIGNER_TEST_POSTGRES_URL=postgres://postgres:test-admin-password@127.0.0.1:55432/postgres \
  pnpm vitest run --project e2e-mainnet packages/remote-signer/test/e2e-mainnet/postgresStore.test.ts
```

The suite creates and drops its own databases and roles, turns TLS on in the server with a certificate it generates, and crashes the server once. Use a server you can throw away.
