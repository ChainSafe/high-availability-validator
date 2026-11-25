#!/bin/bash
# Change only the measured application environment for the KMS denial check.
set -euo pipefail
case "$(uname -m)" in
  x86_64) architecture=x86_64; artifact=ci-amd64; kernel=bzImage ;;
  aarch64) architecture=aarch64; artifact=ci-arm64; kernel=Image ;;
  *) exit 1 ;;
esac
python3 - <<'PY'
import json
from pathlib import Path
directory = Path('enclave/hardware/out')
config = json.loads((directory / 'image-config.json').read_text())
config[0]['Config']['Env'].append('QUALIFICATION_VARIANT=changed')
(directory / 'changed-config.json').write_text(json.dumps(config, indent=2) + '\n')
PY
docker run --rm --mount "type=bind,src=$PWD,dst=/work" nitro-hardware-tools python3 enclave/hardware/assemble.py \
  --arch "$architecture" --rootfs-tar enclave/hardware/out/rootfs.tar \
  --image-config enclave/hardware/out/changed-config.json \
  --cmdline "enclave/kernel/out/$artifact/first/cmdline" --init "/tools/$architecture/init" \
  --kernel "enclave/kernel/out/$artifact/first/$kernel" --output enclave/hardware/out/changed
nitro-cli describe-eif --eif-path enclave/hardware/out/changed/probe.eif > enclave/hardware/out/changed/describe-eif.json
python3 - <<'PY'
import json
from pathlib import Path
directory = Path('enclave/hardware/out')
original = json.loads((directory / 'custom/measurements.json').read_text())['Measurements']
changed = json.loads((directory / 'changed/measurements.json').read_text())['Measurements']
assert original['PCR0'] != changed['PCR0'] and original['PCR2'] != changed['PCR2']
assert original['PCR1'] == changed['PCR1']
PY
