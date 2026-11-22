#!/bin/sh
# Boots the built kernel under QEMU with test/init.c as its ramdisk and checks what it reports.
# QEMU is not the Nitro hypervisor: this shows the kernel boots and is configured as intended,
# not that it runs in an enclave.
set -eu

arch="$1" # Docker TARGETARCH: amd64 | arm64
out=/out
work=/tmp/boot-test
mkdir -p "$work"

case "$arch" in
  amd64)
    triple=x86_64-linux-gnu
    image=bzImage
    console=""
    set -- qemu-system-x86_64 -M microvm -cpu max -serial stdio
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

"$triple-gcc" -static -O1 -Wall -Werror -o "$work/init" /test/init.c
(cd "$work" && echo init | cpio -o -H newc --quiet | gzip -n >initrd.gz)

timeout 600 "$@" -m 512 -display none -monitor none -no-reboot \
  -kernel "$out/$image" -initrd "$work/initrd.gz" \
  -append "$(cat "$out/cmdline") $console" </dev/null | tee "$work/log"

for expected in "NSM_DRIVER ok" "VSOCK ok" "MODULES disabled" "BOOT_OK"; do
  if ! grep -q "^$expected" "$work/log"; then
    echo "Boot check failed: no line \"$expected\"" >&2
    exit 1
  fi
done
echo "Boot check passed"
