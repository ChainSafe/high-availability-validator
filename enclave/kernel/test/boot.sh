#!/bin/bash
# Boots the built kernel under QEMU with test/init.c as its ramdisk and checks what it reports.
# QEMU is not the Nitro hypervisor: this shows the kernel boots and is configured as intended,
# not that it runs in an enclave.
set -euo pipefail

arch="$1" # Docker TARGETARCH: amd64 | arm64
out=/out
work=/tmp/boot-test
mkdir -p "$work"
mode="${2:-boot}"
flags=()
if [ "$mode" = node ]; then
  flags=(-DTEST_NODE)
  cp -a /runtimes/node26 /runtimes/node24 "$work/"
  # Ephemeral test certificate, never used in an enclave image.
  openssl req -x509 -newkey ed25519 -nodes -days 1 -subj /CN=localhost \
    -addext subjectAltName=DNS:localhost -keyout "$work/key.pem" -out "$work/cert.pem"
  for runtime in node26 node24; do
    cp /test/node.mjs "$work/key.pem" "$work/cert.pem" "$work/$runtime/"
  done
elif [ "$mode" != boot ]; then
  echo "Unknown test mode: $mode" >&2
  exit 1
fi

case "$arch" in
  amd64)
    triple=x86_64-linux-gnu
    image=bzImage
    console=""
    # TCG has no kvmclock. Keep legacy timers explicit for TSC calibration.
    set -- qemu-system-x86_64 -M microvm,pit=on,pic=on,rtc=on -cpu max -serial stdio
    ;;
  arm64)
    triple=aarch64-linux-gnu
    image=Image
    # AWS's aarch64 configuration has no driver for QEMU's serial port: use a virtio console
    console="console=hvc0"
    set -- qemu-system-aarch64 -M virt -cpu max -serial none \
      -chardev stdio,id=console -device virtio-serial-device -device virtconsole,chardev=console
    ;;
  *)
    echo "Unsupported architecture: $arch" >&2
    exit 1
    ;;
esac

"$triple-gcc" -static -O1 -Wall -Werror "${flags[@]}" -o "$work/init" /test/init.c
(cd "$work" && find . -print0 | sort -z | cpio --null -o -H newc --quiet | gzip -n) >"$work/../initrd.gz"

timeout 600 "$@" -m 1536 -smp 2 -display none -monitor none -no-reboot \
  -object rng-random,filename=/dev/urandom,id=rng -device virtio-rng-device,rng=rng \
  -kernel "$out/$image" -initrd "$work/../initrd.gz" \
  -append "$(cat "$out/cmdline") $console" </dev/null | tee "$work/log"

for expected in "NSM_DRIVER ok" "VSOCK ok" "MODULES disabled" "VIRTIO_MMIO ok" "AWS_INIT_MOUNTS ok" "BOOT_OK"; do
  if ! grep -q "^$expected" "$work/log"; then
    echo "Boot check failed: no line \"$expected\"" >&2
    exit 1
  fi
done
if [ "$mode" = node ]; then
  grep -q '^NODE_OK 26\.' "$work/log"
  grep -q '^NODE_OK 24\.' "$work/log"
fi
echo "Boot check passed"
