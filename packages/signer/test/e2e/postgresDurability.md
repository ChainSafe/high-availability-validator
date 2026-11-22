# PostgreSQL durability regression

Use an isolated disposable PostgreSQL server. No standby is attached: the intentionally absent member
holds synchronous COMMIT so the test can cancel/terminate it. This exercises real SQL, PostgreSQL
warning delivery and an identical slashing-protection retry, not election or multi-AZ failover.

```sh
docker run --detach --rm --name signer-postgres-durability --publish 127.0.0.1:15439:5432 --env POSTGRES_PASSWORD=local-durability-test postgres:17.6
docker exec signer-postgres-durability psql -U postgres -c "ALTER SYSTEM SET synchronous_standby_names = 'signer_test_unavailable'"
docker exec signer-postgres-durability psql -U postgres -c "SELECT pg_reload_conf()"
SIGNER_POSTGRES_TEST_URL=postgres://postgres:local-durability-test@127.0.0.1:15439/postgres pnpm vitest run --project e2e packages/signer/test/e2e/postgresDurability.test.ts
docker stop signer-postgres-durability
```

Wait for PostgreSQL to finish initialization before the `docker exec` steps. The test refuses a server
without the fixture's exact standby setting, creates uniquely named tables and removes them afterward.
The password above is disposable local test data. Never point this test at a shared or production server.
Without `SIGNER_POSTGRES_TEST_URL` the test is skipped. The three-host acceptance run is separate.
