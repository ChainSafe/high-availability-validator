#!/usr/bin/env python3
"""Validate Terraform locally. Never run a live plan/apply or initialize a backend."""

import argparse
import os
from pathlib import Path
import re
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--terraform", default="terraform")
    parser.add_argument("--skip-init", action="store_true", help="Use previously installed modules/providers")
    parser.add_argument("--plugin-dir", type=Path, help="Optional local provider mirror for offline initialization")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent

    # Do not inherit any AWS credential/configuration mechanism, including web identity and ECS.
    env = {key: value for key, value in os.environ.items() if not key.startswith(("AWS_", "TF_CLI_ARGS", "TF_VAR_"))}
    for key in ("TF_DATA_DIR", "TF_WORKSPACE", "TF_LOG", "TF_LOG_PATH", "TF_REATTACH_PROVIDERS"):
        env.pop(key, None)
    env.update({
        "AWS_EC2_METADATA_DISABLED": "true",
        "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
        "AWS_CONFIG_FILE": os.devnull,
        "CHECKPOINT_DISABLE": "1",
        "TF_IN_AUTOMATION": "1",
    })

    def run(directory, *arguments):
        subprocess.run([args.terraform, f"-chdir={directory}", *arguments], env=env, check=True)

    tests = list(root.rglob("*.tftest.hcl"))
    for path in tests:
        text = path.read_text()
        if ('mock_provider "aws"' not in text
                or re.search(r'(?m)^\s*provider\s+"', text)
                or len(re.findall(r'(?m)^run\s+"', text)) != len(re.findall(r"command\s*=\s*plan\b", text))):
            raise SystemExit(f"Refusing non-mocked or non-plan-only tests: {path}")

    run(root, "fmt", "-check", "-recursive", "-no-color")
    directories = sorted(path.parent for path in root.rglob("versions.tf") if ".terraform" not in path.parts)
    for directory in directories:
        print(f"\nValidating {directory.relative_to(root)}", flush=True)
        if not args.skip_init:
            arguments = ["init", "-backend=false", "-input=false", "-no-color"]
            if args.plugin_dir:
                arguments.append(f"-plugin-dir={args.plugin_dir.resolve()}")
            run(directory, *arguments)
        run(directory, "validate", "-no-color")
        if (directory / "tests").is_dir():
            run(directory, "test", "-no-color")
    print(f"\nValidated {len(directories)} modules/roots and {len(tests)} mocked test files.")


if __name__ == "__main__":
    main()
