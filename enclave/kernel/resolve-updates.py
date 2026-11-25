#!/usr/bin/env python3
"""Resolve current kernel/Node releases once, then replay those exact inputs in every job."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import Request, urlopen


BUILD_ARGS = {
    "LINUX_VERSION", "LINUX_SHA256", "LINUX_SIGNATURE_SHA256", "SOURCE_DATE_EPOCH",
    "NODE24_IMAGE", "NODE26_IMAGE",
}
TOOLCHAIN_ARGS = {"DEBIAN_IMAGE", "DEBIAN_SNAPSHOT"}
SHA256 = r"[0-9a-f]{64}"
IMAGE = rf"(?:public\.ecr\.aws/docker/library/)?node:(\d+\.\d+\.\d+)-([a-z0-9-]+)@sha256:{SHA256}"


def fetch(url, limit=8 * 1024 * 1024):
    request = Request(url, headers={"User-Agent": "nitro-kernel-build-inputs"})
    with urlopen(request, timeout=60) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"Oversized upstream metadata: {url}")
    return data


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d+\.\d+\.\d+", value):
        raise ValueError(f"Unexpected stable version: {value}")
    return tuple(map(int, value.split(".")))


def pin(text, name):
    values = re.findall(rf"^ARG {name}=(\S+)$", text, re.M)
    if len(values) != 1:
        raise ValueError(f"Expected exactly one {name} pin")
    return values[0]


def baseline(root):
    kernel = (root / "enclave/kernel/Dockerfile").read_text()
    pins = {name: pin(kernel, name) for name in BUILD_ARGS | TOOLCHAIN_ARGS}
    if pin((root / "Dockerfile").read_text(), "NODE_IMAGE") != pins["NODE26_IMAGE"]:
        raise ValueError("Signer and kernel-test Node 26 defaults differ")
    return pins


def revision(root):
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()


def latest_kernel(releases, floor):
    minimum = version(floor)
    candidates = [item for item in releases if not item.get("iseol", False)
                  and re.fullmatch(r"\d+\.\d+\.\d+", item["version"])
                  and version(item["version"])[:2] == minimum[:2]]
    if not candidates:
        raise ValueError(f"No maintained {minimum[0]}.{minimum[1]}.y kernel in the release feed")
    selected = max(candidates, key=lambda item: version(item["version"]))
    if version(selected["version"]) < minimum:
        raise ValueError("Kernel release feed would downgrade the checked-in baseline")
    return selected


def latest_node(releases, floor):
    minimum = version(floor)
    candidates = [item["version"][1:] for item in releases if item.get("lts")
                  and re.fullmatch(r"v\d+\.\d+\.\d+", item["version"])
                  and version(item["version"][1:])[0] == minimum[0]]
    if not candidates:
        raise ValueError(f"No Node {minimum[0]} LTS release in the feed")
    selected = max(candidates, key=version)
    if version(selected) < minimum:
        raise ValueError("Node release feed would downgrade the checked-in baseline")
    return selected


def require_supported_node(schedule, major, today):
    entry = schedule[f"v{major}"]
    if not date.fromisoformat(entry["lts"]) <= today < date.fromisoformat(entry["end"]):
        raise ValueError(f"Node {major} is outside its supported LTS lifetime; review the selected majors")


def checksum(text, filename):
    matches = re.findall(rf"^({SHA256})\s+\*?{re.escape(filename)}$", text, re.M)
    if len(matches) != 1:
        raise ValueError(f"Expected exactly one upstream checksum for {filename}")
    return matches[0]


def inspect_image(tag):
    # One registry lookup returns both the index digest and its platforms, avoiding
    # a tag-update race between separate digest/platform lookups.
    result = subprocess.run(
        ["docker", "buildx", "imagetools", "inspect", tag, "--format", "{{json .Manifest}}"],
        check=True, capture_output=True, text=True, timeout=120,
    )
    manifest = json.loads(result.stdout)
    digest = manifest.get("digest", "")
    if not re.fullmatch(rf"sha256:{SHA256}", digest):
        raise ValueError(f"Invalid image digest for {tag}")
    platforms = {(item.get("platform", {}).get("os"), item.get("platform", {}).get("architecture"))
                 for item in manifest.get("manifests", [])}
    if not {("linux", "amd64"), ("linux", "arm64")} <= platforms:
        raise ValueError(f"{tag} is not yet published for both Linux architectures")
    return f"{tag}@{digest}"


def resolve(root, mirror=False):
    pins = baseline(root)
    release = latest_kernel(json.loads(fetch("https://www.kernel.org/releases.json"))["releases"],
                            pins["LINUX_VERSION"])
    selected_kernel = release["version"]
    kernel_url = f"https://cdn.kernel.org/pub/linux/kernel/v{version(selected_kernel)[0]}.x"
    source_hash = checksum(fetch(f"{kernel_url}/sha256sums.asc").decode(),
                           f"linux-{selected_kernel}.tar.xz")
    signature_hash = hashlib.sha256(fetch(f"{kernel_url}/linux-{selected_kernel}.tar.sign", 65536)).hexdigest()
    # The checksum list is transport metadata, not our trust anchor. build.sh still
    # verifies the developer's signature with the reviewed key before extraction.
    released = date.fromisoformat(release["released"]["isodate"])
    epoch = str(int(datetime.combine(released, time(), tzinfo=timezone.utc).timestamp()))
    args = {
        "LINUX_VERSION": selected_kernel,
        "LINUX_SHA256": source_hash,
        "LINUX_SIGNATURE_SHA256": signature_hash,
        "SOURCE_DATE_EPOCH": epoch,
    }
    nodes = json.loads(fetch("https://nodejs.org/dist/index.json"))
    schedule = json.loads(fetch("https://raw.githubusercontent.com/nodejs/Release/main/schedule.json"))
    tags = {}
    for major in (24, 26):
        require_supported_node(schedule, major, datetime.now(timezone.utc).date())
        match = re.fullmatch(IMAGE, pins[f"NODE{major}_IMAGE"])
        if match is None or version(match[1])[0] != major:
            raise ValueError(f"Invalid Node {major} baseline image")
        selected = latest_node(nodes, match[1])
        prefix = "public.ecr.aws/docker/library/" if mirror else ""
        tags[f"NODE{major}_IMAGE"] = f"{prefix}node:{selected}-{match[2]}"
    with ThreadPoolExecutor(max_workers=2) as pool:
        args.update(zip(tags, pool.map(inspect_image, tags.values())))
    manifest = {
        "schema": 1,
        "commit": revision(root),
        "resolved_at": datetime.now(timezone.utc).isoformat(),
        "toolchain": {name: pins[name] for name in sorted(TOOLCHAIN_ARGS)},
        "build_args": args,
    }
    validate(root, manifest)
    return manifest


def validate(root, manifest):
    if manifest.get("schema") != 1 or manifest.get("commit") != revision(root):
        raise ValueError("Build inputs must match the checked-out commit and schema")
    pins = baseline(root)
    if manifest.get("toolchain") != {name: pins[name] for name in TOOLCHAIN_ARGS}:
        raise ValueError("Build inputs do not match the reviewed compiler image/snapshot")
    args = manifest.get("build_args", {})
    if set(args) != BUILD_ARGS or not all(isinstance(value, str) for value in args.values()):
        raise ValueError("Unexpected build arguments")
    selected, minimum = version(args["LINUX_VERSION"]), version(pins["LINUX_VERSION"])
    if selected[:2] != minimum[:2] or selected < minimum:
        raise ValueError("Kernel input changes series or downgrades the baseline")
    for name in ("LINUX_SHA256", "LINUX_SIGNATURE_SHA256"):
        if not re.fullmatch(SHA256, args[name]):
            raise ValueError(f"Invalid {name}")
    if not re.fullmatch(r"[0-9]{10}", args["SOURCE_DATE_EPOCH"]):
        raise ValueError("Invalid SOURCE_DATE_EPOCH")
    for major in (24, 26):
        name = f"NODE{major}_IMAGE"
        selected, minimum = re.fullmatch(IMAGE, args[name]), re.fullmatch(IMAGE, pins[name])
        if (selected is None or minimum is None or version(selected[1])[0] != major
                or selected[2] != minimum[2] or version(selected[1]) < version(minimum[1])):
            raise ValueError(f"Invalid Node {major} image, variant change, or downgrade")


def apply(root, manifest):
    validate(root, manifest)
    replacements = {
        root / "enclave/kernel/Dockerfile": manifest["build_args"],
        root / "Dockerfile": {"NODE_IMAGE": manifest["build_args"]["NODE26_IMAGE"]},
    }
    updated = {}
    for path, args in replacements.items():
        text = path.read_text()
        for name, value in args.items():
            pin(text, name)
            text = re.sub(rf"^ARG {name}=\S+$", lambda _: f"ARG {name}={value}", text, flags=re.M)
        updated[path] = text
    for path, text in updated.items():
        path.write_text(text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="Record the exact build-input manifest")
    parser.add_argument("--github-output", type=Path, help="Also publish the manifest as a job output")
    parser.add_argument("--mirror", action="store_true", help="Use Public ECR explicitly (may lag Docker Hub)")
    parser.add_argument("--apply", metavar="MANIFEST", help="Apply saved inputs to this checkout; '-' reads stdin")
    args = parser.parse_args()
    if args.apply and (args.mirror or args.github_output):
        parser.error("--apply cannot be combined with resolution options")
    root = Path(__file__).resolve().parents[2]
    if args.apply:
        manifest = json.loads(sys.stdin.read() if args.apply == "-" else Path(args.apply).read_text())
        apply(root, manifest)
    else:
        manifest = resolve(root, args.mirror)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    if args.github_output:
        with args.github_output.open("a") as output:
            output.write("manifest=" + json.dumps(manifest, separators=(",", ":")) + "\n")
    for name, value in sorted(manifest["build_args"].items()):
        print(f"{name}={value}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Build input resolution failed: {error}", file=sys.stderr)
        sys.exit(1)
