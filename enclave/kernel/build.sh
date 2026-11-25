#!/bin/bash
# Builds the enclave kernel for one architecture. Runs inside the Dockerfile's build stage.
# Inputs under /src are already hash-checked by the Dockerfile.
set -euo pipefail

arch="$1" # Docker TARGETARCH: amd64 | arm64
expected_version="$2"
src=/src
out=/out
tree=/build/linux

case "$arch" in
  amd64)
    kernel_arch=x86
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
# The developer signs the uncompressed tar. Verify before extracting or executing
# any kernel build scripts. sqv ships with the pinned Debian apt toolchain.
xz -dc "$src/linux.tar.xz" | sqv --keyring "$src/gregkh.asc" \
  --signature-file "$src/linux.tar.sign" /dev/stdin
tar -xf "$src/linux.tar.xz" --strip-components=1 -C "$tree"
cd "$tree"

# A valid signature must belong to the selected release, not an older signed tarball.
kernel_version="$(make -s kernelversion)"
if [ "$kernel_version" != "$expected_version" ]; then
  echo "Signed kernel source is $kernel_version, expected $expected_version" >&2
  exit 1
fi

# Not in mainline: without it parent and enclave can deadlock on full vsock queues (05a, Kernel)
patch -p1 --batch --forward --fuzz=0 --no-backup-if-mismatch <"$src/vsock-pushback.patch"

# AWS's configuration for its own enclave kernel, then our changes. The last assignment wins.
# `x86_64: <line>` and `aarch64: <line>` apply to one architecture
for_arch() {
  sed -e "s/^$aws_arch: //" -e '/^x86_64: /d' -e '/^aarch64: /d' "$1"
}
{
  cat "$src/aws-config-$aws_arch"
  for_arch "$src/nitro.config"
} >.config

# The same compiler name on every build platform: it is embedded in the kernel's version string
make_kernel() {
  make ARCH="$kernel_arch" CROSS_COMPILE="$triple-" HOSTCC=gcc "$@"
}

# Reproducible build (Documentation/kbuild/reproducible-builds.rst)
KBUILD_BUILD_TIMESTAMP="$(LC_ALL=C TZ=UTC date -u -d "@$SOURCE_DATE_EPOCH")"
export KBUILD_BUILD_TIMESTAMP
export KBUILD_BUILD_USER=build
export KBUILD_BUILD_HOST=build
export KBUILD_BUILD_VERSION=1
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
  case "$line" in
    "# CONFIG_"*)
      # Off, or hidden because what it depends on is off: either way it is not built
      option="${line#"# "}"
      option="${option%" is not set"}"
      if grep -q -- "^$option=" .config; then
        echo "Kernel configuration enables: $option" >&2
        exit 1
      fi
      ;;
    *)
      if ! grep -qxF -- "$line" .config; then
        echo "Kernel configuration lacks: $line" >&2
        exit 1
      fi
      ;;
  esac
done < <(for_arch "$src/required.config")

make_kernel -j"$(nproc)" "$image"

cp "arch/$kernel_arch/boot/$image" "$out/$image"
cp .config "$out/$image.config"

if [ "$arch" = arm64 ]; then
  # The Nitro loader places an aarch64 image at the header's `text_offset`. Linux now writes 0
  # there ("the loader chooses"), which the Nitro loader takes literally. Set it to 2 MiB, as
  # AWS's own kernel build does (aws-nitro-enclaves-sdk-bootstrap kernel/kernel.nix).
  test "$(od -An -tx1 -j56 -N4 "$out/$image" | tr -d ' \n')" = 41524d64
  printf '\000\000\040\000\000\000\000\000' | dd of="$out/$image" bs=1 count=8 seek=8 conv=notrunc status=none
  test "$(od -An -tx1 -j8 -N8 "$out/$image" | tr -d ' \n')" = 0000200000000000
fi

cp "$src/aws-cmdline-$aws_arch" "$out/cmdline"
{
  printf 'LINUX_VERSION=%s\n' "$kernel_version"
  printf 'SOURCE_DATE_EPOCH=%s\n' "$SOURCE_DATE_EPOCH"
  printf 'BUILD_ARCH=%s\nTARGET_ARCH=%s\n' "$(uname -m)" "$arch"
  "$triple-gcc" --version
  "$triple-ld" --version
  dpkg-query -W -f='${Package}=${Version}\n' | LC_ALL=C sort
  cd "$src"
  sha256sum linux.tar.xz linux.tar.sign gregkh.asc vsock-pushback.patch "aws-config-$aws_arch" \
    "aws-cmdline-$aws_arch" nitro.config required.config /build/build.sh
} >"$out/build-info.txt"
(cd "$out" && sha256sum "$image" "$image.config" cmdline build-info.txt >sha256sums)
cat "$out/sha256sums"
