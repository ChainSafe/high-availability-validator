#!/bin/sh
# Builds the enclave kernel for one architecture. Runs inside the Dockerfile's build stage.
# Inputs under /src are already hash-checked by the Dockerfile.
set -eu

arch="$1" # Docker TARGETARCH: amd64 | arm64
src=/src
out=/out
tree=/build/linux

case "$arch" in
  amd64)
    kernel_arch=x86_64
    triple=x86_64-linux-gnu
    image=bzImage
    aws_arch=x86_64
    ;;
  arm64)
    kernel_arch=arm64
    triple=aarch64-linux-gnu
    image=Image
    aws_arch=aarch64
    ;;
  *)
    echo "Unsupported architecture: $arch" >&2
    exit 1
    ;;
esac

mkdir -p "$tree" "$out"
tar -xf "$src/linux.tar.xz" --strip-components=1 -C "$tree"
cd "$tree"

# Not in mainline: without it parent and enclave can deadlock on full vsock queues (05a, Kernel)
patch -p1 --no-backup-if-mismatch <"$src/vsock-pushback.patch"

# AWS's configuration for its own enclave kernel, then our changes. The last assignment wins.
cat "$src/aws-config-$aws_arch" "$src/nitro.config" >.config

# The same compiler name on every build platform: it is embedded in the kernel's version string
make_kernel() {
  make ARCH="$kernel_arch" CROSS_COMPILE="$triple-" HOSTCC=gcc "$@"
}

# Reproducible build (Documentation/kbuild/reproducible-builds.rst)
KBUILD_BUILD_TIMESTAMP="$(LC_ALL=C TZ=UTC date -u -d "@$SOURCE_DATE_EPOCH")"
export KBUILD_BUILD_TIMESTAMP
export KBUILD_BUILD_USER=build
export KBUILD_BUILD_HOST=build
export LC_ALL=C
export TZ=UTC

make_kernel olddefconfig

# `olddefconfig` drops an option whose dependencies are not met, silently. Fail instead.
while IFS= read -r line; do
  case "$line" in
    CONFIG_*=* | "# CONFIG_"*" is not set") ;;
    # Blank lines and comments
    *) continue ;;
  esac
  if ! grep -qxF -- "$line" .config; then
    echo "Kernel configuration lacks: $line" >&2
    exit 1
  fi
done <"$src/required.config"

make_kernel -j"$(nproc)" "$image"

cp "arch/$kernel_arch/boot/$image" "$out/$image"
cp .config "$out/$image.config"

if [ "$arch" = arm64 ]; then
  # The Nitro loader places an aarch64 image at the header's `text_offset`. Linux now writes 0
  # there ("the loader chooses"), which the Nitro loader takes literally. Set it to 2 MiB, as
  # AWS's own kernel build does (aws-nitro-enclaves-sdk-bootstrap kernel/kernel.nix).
  printf '\000\000\040\000\000\000\000\000' | dd of="$out/$image" bs=1 count=8 seek=8 conv=notrunc status=none
fi

cp "$src/aws-cmdline-$aws_arch" "$out/cmdline"
(cd "$out" && sha256sum "$image" "$image.config" cmdline >sha256sums)
cat "$out/sha256sums"
