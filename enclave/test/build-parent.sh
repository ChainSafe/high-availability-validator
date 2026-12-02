#!/bin/bash
# Run on a disposable qualification parent from the extracted source directory.
set -euo pipefail
: "${NODE_IMAGE:?Set NODE_IMAGE to the kernel CI build-inputs manifest value}"
test "$(nitro-cli describe-enclaves)" = '[]'
# Stopping the service alone does not return reserved hugepages to the allocator.
systemctl stop nitro-enclaves-allocator
for page in /sys/devices/system/node/node*/hugepages/hugepages-*/nr_hugepages; do
  printf '0' > "$page"
done
mkdir -p enclave/test/out
docker build -f enclave/build/Dockerfile -t nitro-eif-tools enclave/build
docker build -f enclave/test/Dockerfile.tools -t nitro-hardware-tools enclave/test
docker build --target enclave-probe --build-arg "NODE_IMAGE=$NODE_IMAGE" -t nitro-probe-base .
docker build -f enclave/test/Dockerfile.probe -t nitro-probe enclave/test
docker build --target parent --build-arg "NODE_IMAGE=$NODE_IMAGE" --output type=local,dest=enclave/test/out/parent .
docker create --name nitro-probe-export nitro-probe
trap 'docker rm -f nitro-probe-export >/dev/null' EXIT
docker export --output enclave/test/out/rootfs.tar nitro-probe-export
docker image inspect nitro-probe > enclave/test/out/image-config.json
docker image inspect nitro-hardware-tools > enclave/test/out/tools-image-config.json
docker run --rm nitro-hardware-tools cat /tools/compiler.txt /tools/init-sha256sums > enclave/test/out/toolchain.txt
if ! systemctl start nitro-enclaves-allocator; then
  # A large build can leave enough free RAM but too few contiguous hugepages.
  # This script is restricted to an idle disposable parent, checked above.
  test "$(nitro-cli describe-enclaves)" = '[]'
  sync
  printf '3' > /proc/sys/vm/drop_caches
  printf '1' > /proc/sys/vm/compact_memory
  systemctl restart nitro-enclaves-allocator
fi
