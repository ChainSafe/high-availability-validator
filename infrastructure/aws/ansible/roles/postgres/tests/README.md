# PostgreSQL helper tests

Mount this role as `/module` in disposable Linux containers:

```sh
docker run --rm --network none --entrypoint bash \
  --mount "type=bind,source=$PWD/infrastructure/aws/ansible/roles/postgres,target=/module,readonly" \
  public.ecr.aws/docker/library/postgres:17.6 /module/tests/bootstrap.sh

docker run --rm --entrypoint bash \
  --mount "type=bind,source=$PWD/infrastructure/aws/ansible/roles/postgres,target=/module,readonly" \
  public.ecr.aws/amazonlinux/amazonlinux:2023 /module/tests/install.sh
```

Run from the repository root. The first test uses a real PostgreSQL server to verify SCRAM login,
bootstrap retries, unchanged rows/passwords, and invalid-verifier rejection. The second installs real
packages and checks interrupted installs, concurrent reruns, immutable installed versions, preserved
state, and startup guards. Systemd, mounts, udev, and watchdog operations are simulated; no real
watchdog is loaded. These tests do not establish a working three-node failover topology.
