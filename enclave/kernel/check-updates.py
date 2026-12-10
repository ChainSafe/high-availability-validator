#!/usr/bin/env python3
"""Report stale kernel/Node pins. Read-only: never changes or promotes a release."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import Request, urlopen


def fetch(url):
    request = Request(url, headers={"User-Agent": "nitro-kernel-update-check"})
    with urlopen(request, timeout=30) as response:
        return json.load(response)


def version(value):
    if not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise ValueError(f"Unexpected stable version: {value}")
    return tuple(map(int, value.split(".")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--images", action="store_true",
        help="Also check upstream image tags for refreshed runtime/toolchain packages",
    )
    parser.add_argument(
        "--mirror", action="store_true",
        help="Use the official AWS Public ECR image mirror; it may lag Docker Hub",
    )
    args = parser.parse_args()
    if args.mirror and not args.images:
        parser.error("--mirror requires --images")
    script = Path(__file__).resolve()
    dockerfile = script.with_name("Dockerfile").read_text()
    kernel_pin = re.search(r"^ARG LINUX_VERSION=(\S+)$", dockerfile, re.M).group(1)
    series = ".".join(kernel_pin.split(".")[:2]) + "."
    kernels = fetch("https://www.kernel.org/releases.json")["releases"]
    candidates = [
        item["version"] for item in kernels
        if item["version"].startswith(series) and not item.get("iseol", False)
    ]
    if not candidates:
        raise ValueError(f"No maintained {series}y kernel in the release feed")
    checks = [("Linux", kernel_pin, max(candidates, key=version))]

    signer = (script.parents[2] / "Dockerfile").read_text()
    signer_pin = re.search(r"^ARG NODE_IMAGE=(\S+)$", signer, re.M).group(1)
    preferred_pin = re.search(r"^ARG NODE26_IMAGE=(\S+)$", dockerfile, re.M).group(1)
    checks.append(("Signer/test runtime consistency", signer_pin, preferred_pin))

    nodes = fetch("https://nodejs.org/dist/index.json")
    pins = re.findall(r"^ARG NODE(24|26)_IMAGE=.*?node:(\d+\.\d+\.\d+)-", dockerfile, re.M)
    if {major for major, _ in pins} != {"24", "26"} or len(pins) != 2:
        raise ValueError("Expected exactly one pin for each tested Node LTS major")
    for major, pin in pins:
        releases = [
            item["version"][1:] for item in nodes
            if item["version"].startswith(f"v{major}.") and item.get("lts")
        ]
        checks.append((f"Node {major}", pin, max(releases, key=version)))

    if args.images:
        print("Image registry: " + ("AWS Public ECR mirror" if args.mirror else "Docker Hub"), flush=True)
        images = re.findall(r"^ARG (DEBIAN_IMAGE|NODE(?:24|26)_IMAGE)=(\S+)$", dockerfile, re.M)
        if len(images) != 3:
            raise ValueError("Expected three pinned build/runtime images")

        def inspect_image(item):
            name, image = item
            tag, digest = image.split("@")
            if name == "DEBIAN_IMAGE":
                tag = "debian:trixie-slim"
            if args.mirror:
                tag = "public.ecr.aws/docker/library/" + tag
            result = subprocess.run(
                ["docker", "buildx", "imagetools", "inspect", tag],
                check=True, capture_output=True, text=True, timeout=90,
            )
            latest = re.search(r"^Digest:\s+(sha256:[0-9a-f]{64})$", result.stdout, re.M)
            if latest is None:
                raise ValueError(f"No manifest digest for {tag}")
            return name, digest, latest.group(1)

        with ThreadPoolExecutor(max_workers=3) as pool:
            checks.extend(pool.map(inspect_image, images))

    stale = False
    for name, pin, latest in checks:
        matches = pin == latest
        print(f"{name}: pinned={pin} latest={latest} {'OK' if matches else 'REVIEW REQUIRED'}")
        stale |= not matches
    if stale:
        print("Update hashes/signatures and runtime digests; rebuild, qualify and roll out the EIF.")
    return int(stale)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"Update check failed: {error}", file=sys.stderr)
        sys.exit(1)
