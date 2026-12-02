#!/bin/bash
# SSM-only diagnostic hosts; no signer keys or persistent signer data.
set -euo pipefail
mkdir -p /opt/nitro-hw/evidence
dnf install -y docker aws-nitro-enclaves-cli aws-nitro-enclaves-cli-devel git libatomic libstdc++ python3.11 python3.11-pip openssl
systemctl enable --now docker
printf '%s\n' '---' 'cpu_count: 2' 'memory_mib: 4096' > /etc/nitro_enclaves/allocator.yaml
systemctl enable --now nitro-enclaves-allocator
python3.11 -m venv /opt/nitro-hw/venv
/opt/nitro-hw/venv/bin/pip install boto3 cbor2 cryptography
/opt/nitro-hw/venv/bin/pip freeze > /opt/nitro-hw/evidence/python-packages.txt
rpm -qa | sort > /opt/nitro-hw/evidence/parent-packages.txt
uname -a > /opt/nitro-hw/evidence/parent-kernel.txt
nitro-cli --version > /opt/nitro-hw/evidence/nitro-cli-version.txt
cp /etc/nitro_enclaves/allocator.yaml /opt/nitro-hw/evidence/allocator.yaml
systemctl status nitro-enclaves-allocator --no-pager
cat /sys/module/nitro_enclaves/parameters/ne_cpus
ls -l /dev/nitro_enclaves /dev/vsock
docker version
docker buildx version
