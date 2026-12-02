#!/bin/bash
# After build-parent.sh. Kernel CI archive is staged at /opt/nitro-hw/kernels.tar.gz.
set -euo pipefail
case "$(uname -m)" in
  x86_64) architecture=x86_64; artifact=ci-amd64; kernel=bzImage ;;
  aarch64) architecture=aarch64; artifact=ci-arm64; kernel=Image ;;
  *) exit 1 ;;
esac
mkdir -p enclave/kernel/out
tar -xzf /opt/nitro-hw/kernels.tar.gz -C enclave/kernel/out
mkdir -p enclave/test/out/stock
cp "/usr/share/nitro_enclaves/blobs/$kernel" /usr/share/nitro_enclaves/blobs/nsm.ko enclave/test/out/stock/
cp "/usr/share/nitro_enclaves/blobs/$kernel.config" enclave/test/out/stock/
sha256sum /usr/share/nitro_enclaves/blobs/* > enclave/test/out/stock/shasums.txt
assemble() {
  docker run --rm --mount "type=bind,src=$PWD,dst=/work" nitro-eif-tools python3 enclave/build/assemble.py \
    --name nitro-hardware-probe --version 1 --build-time 2026-11-25T00:00:00Z --hostname nitro-probe \
    --arch "$architecture" --rootfs-tar enclave/test/out/rootfs.tar \
    --image-config enclave/test/out/image-config.json \
    --cmdline "enclave/kernel/out/$artifact/first/cmdline" --init "/tools/$architecture/init" "$@"
}
assemble --kernel "enclave/test/out/stock/$kernel" --nsm-module enclave/test/out/stock/nsm.ko --output enclave/test/out/control
assemble --kernel "enclave/kernel/out/$artifact/first/$kernel" --output enclave/test/out/custom
assemble --kernel "enclave/kernel/out/$artifact/first/$kernel" --output enclave/test/out/custom-repeat
cmp enclave/test/out/custom/enclave.eif enclave/test/out/custom-repeat/enclave.eif
for variant in control custom custom-repeat; do
  nitro-cli describe-eif --eif-path "enclave/test/out/$variant/enclave.eif" > "enclave/test/out/$variant/describe-eif.json"
done
if [ "$architecture" = aarch64 ]; then
  python3 - <<'PY'
from pathlib import Path
original = Path('enclave/kernel/out/ci-arm64/first/Image').read_bytes()
assert int.from_bytes(original[8:16], 'little') == 2 * 1024 * 1024
# The final build.sh step only changes this header word from upstream's zero.
Path('enclave/test/out/Image-offset-zero').write_bytes(original[:8] + bytes(8) + original[16:])
PY
  assemble --kernel enclave/test/out/Image-offset-zero --output enclave/test/out/offset-zero
  nitro-cli describe-eif --eif-path enclave/test/out/offset-zero/enclave.eif > enclave/test/out/offset-zero/describe-eif.json
fi
