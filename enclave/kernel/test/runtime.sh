#!/bin/sh
# Copy Node and the official image's library tree without executing target code.
# Keep symlinks and loader paths intact; QEMU validates the resulting runtime.
# These test files are not the production EIF filesystem.
set -eu
root="$1"
out="$2"
mkdir -p "$out/dev" "$out/proc" "$out/tmp" "$out/usr"
cp "$root/usr/local/bin/node" "$out/node"
for path in lib lib64 usr/lib usr/lib64; do
  if [ -e "$root/$path" ] || [ -L "$root/$path" ]; then
    cp -a "$root/$path" "$out/$path"
  fi
done
