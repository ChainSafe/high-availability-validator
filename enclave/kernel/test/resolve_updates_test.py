"""Release-selection and replay guarantees; no network or Docker required."""

from copy import deepcopy
from datetime import date
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("resolver", Path(__file__).parents[1] / "resolve-updates.py")
resolver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resolver)


class ResolveUpdatesTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.kernel_file = self.root / "enclave/kernel/Dockerfile"
        self.kernel_file.parent.mkdir(parents=True)
        self.pins = {
            "LINUX_VERSION": "6.12.119", "LINUX_SHA256": "a" * 64,
            "LINUX_SIGNATURE_SHA256": "b" * 64, "SOURCE_DATE_EPOCH": "1795392000",
            "NODE24_IMAGE": "node:24.22.3-bookworm-slim@sha256:" + "c" * 64,
            "NODE26_IMAGE": "node:26.13.1-bookworm-slim@sha256:" + "d" * 64,
            "DEBIAN_IMAGE": "debian@sha256:" + "e" * 64, "DEBIAN_SNAPSHOT": "20261124T000000Z",
        }
        self.kernel_file.write_text("".join(f"ARG {name}={value}\n" for name, value in self.pins.items())
                                    + "# Keep the rest of the recipe unchanged.\n")
        (self.root / "Dockerfile").write_text("ARG NODE_IMAGE=" + self.pins["NODE26_IMAGE"] + "\nFROM ${NODE_IMAGE}\n")
        self.commit = "f" * 40
        self.revision = patch.object(resolver, "revision", return_value=self.commit)
        self.revision.start()
        self.addCleanup(self.revision.stop)

    def resolve_fixture(self):
        releases = {"releases": [
            {"version": "6.12.119", "released": {"isodate": "2026-11-23"}},
            {"version": "6.18.66", "released": {"isodate": "2026-11-25"}},
            {"version": "6.12.120", "released": {"isodate": "2026-11-25"}},
        ]}
        nodes = [{"version": value, "lts": lts} for value, lts in [
            ("v26.13.2", "lts"), ("v24.22.4", "lts"), ("v27.1.0", False),
            ("v26.13.1", "lts"), ("v24.22.3", "lts"), ("v26.14.0-rc.1", "lts"),
        ]]
        responses = {
            "https://www.kernel.org/releases.json": json.dumps(releases).encode(),
            "https://nodejs.org/dist/index.json": json.dumps(nodes).encode(),
            "https://raw.githubusercontent.com/nodejs/Release/main/schedule.json": json.dumps({
                f"v{major}": {"lts": "2000-01-01", "end": "2099-01-01"} for major in (24, 26)
            }).encode(),
            "https://cdn.kernel.org/pub/linux/kernel/v6.x/sha256sums.asc":
                ("1" * 64 + "  linux-6.12.120.tar.xz\n").encode(),
            "https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.120.tar.sign": b"signature fixture",
        }
        with patch.object(resolver, "fetch", side_effect=lambda url, *args: responses[url]), \
                patch.object(resolver, "inspect_image", side_effect=lambda tag: tag + "@sha256:" + "2" * 64):
            return resolver.resolve(self.root)

    def test_new_releases_are_selected_and_replayed_in_both_dockerfiles(self):
        manifest = self.resolve_fixture()
        args = manifest["build_args"]
        self.assertEqual(args["LINUX_VERSION"], "6.12.120")
        self.assertEqual(args["LINUX_SHA256"], "1" * 64)
        self.assertEqual(args["LINUX_SIGNATURE_SHA256"], hashlib.sha256(b"signature fixture").hexdigest())
        self.assertEqual(args["SOURCE_DATE_EPOCH"], "1795564800")
        self.assertIn("node:26.13.2-bookworm-slim@", args["NODE26_IMAGE"])
        self.assertIn("node:24.22.4-bookworm-slim@", args["NODE24_IMAGE"])
        self.assertEqual(resolver.baseline(self.root), self.pins, "resolution must not edit the checkout")
        resolver.apply(self.root, manifest)
        self.assertEqual(resolver.baseline(self.root), self.pins | args)
        self.assertIn("# Keep the rest of the recipe unchanged.", self.kernel_file.read_text())
        # Replaying a saved result does not query mutable release feeds or tags.
        with patch.object(resolver, "fetch", side_effect=AssertionError("unexpected network")):
            resolver.apply(self.root, manifest)

    def test_current_version_can_receive_a_new_image_digest(self):
        manifest = self.resolve_fixture()
        manifest["build_args"]["NODE26_IMAGE"] = "node:26.13.1-bookworm-slim@sha256:" + "3" * 64
        resolver.apply(self.root, manifest)
        self.assertEqual(resolver.baseline(self.root)["NODE26_IMAGE"], manifest["build_args"]["NODE26_IMAGE"])

    def test_only_the_selected_maintained_series_is_eligible(self):
        for releases in ([{"version": "6.18.65"}], [{"version": "6.12.120", "iseol": True}],
                         [{"version": "6.12.120-rc1"}], [{"version": "6.12.118"}]):
            with self.subTest(releases=releases), self.assertRaises(ValueError):
                resolver.latest_kernel(releases, "6.12.119")

    def test_node_requires_a_current_lts_release_without_downgrade(self):
        for releases in ([{"version": "v27.1.0", "lts": False}],
                         [{"version": "v26.14.0", "lts": False}],
                         [{"version": "v26.13.0", "lts": "lts"}]):
            with self.subTest(releases=releases), self.assertRaises(ValueError):
                resolver.latest_node(releases, "26.13.1")

    def test_bad_manifest_cannot_partially_rewrite_inputs(self):
        good = self.resolve_fixture()
        mutations = [
            ("LINUX_VERSION", "6.18.65"), ("LINUX_VERSION", "6.12.118"),
            ("LINUX_VERSION", "6.12.120\nRUN untrusted"), ("LINUX_SHA256", "bad"),
            ("SOURCE_DATE_EPOCH", "not-a-date"),
            ("NODE26_IMAGE", "node:27.1.0-bookworm-slim@sha256:" + "2" * 64),
            ("NODE26_IMAGE", "node:26.13.2-alpine@sha256:" + "2" * 64),
            ("NODE24_IMAGE", "node:24.22.2-bookworm-slim@sha256:" + "2" * 64),
            ("UNEXPECTED", "value"),
        ]
        for key, value in mutations:
            with self.subTest(key=key, value=value):
                manifest = deepcopy(good)
                manifest["build_args"][key] = value
                with self.assertRaises(ValueError):
                    resolver.apply(self.root, manifest)
                self.assertEqual(resolver.baseline(self.root), self.pins)

    def test_historical_lts_releases_are_not_treated_as_still_supported(self):
        schedule = {"v24": {"lts": "2025-10-28", "end": "2028-04-30"}}
        resolver.require_supported_node(schedule, 24, date(2026, 11, 25))
        for today in (date(2025, 10, 27), date(2028, 4, 30), date(2029, 1, 1)):
            with self.subTest(today=today), self.assertRaises(ValueError):
                resolver.require_supported_node(schedule, 24, today)

    def test_replay_requires_the_same_commit_and_toolchain(self):
        for field, value in (("commit", "0" * 40), ("toolchain", {}), ("schema", 2)):
            with self.subTest(field=field):
                manifest = self.resolve_fixture()
                manifest[field] = value
                with self.assertRaises(ValueError):
                    resolver.apply(self.root, manifest)

    def test_missing_or_duplicate_source_checksums_fail(self):
        line = "a" * 64 + "  linux-6.12.120.tar.xz\n"
        self.assertEqual(resolver.checksum(line, "linux-6.12.120.tar.xz"), "a" * 64)
        for text in ("", line + line, line.replace(".tar.xz", ".tar.gz")):
            with self.subTest(text=text), self.assertRaises(ValueError):
                resolver.checksum(text, "linux-6.12.120.tar.xz")

    def test_registry_requires_both_architectures_and_a_digest(self):
        manifest = {"digest": "sha256:" + "a" * 64, "manifests": [
            {"platform": {"os": "linux", "architecture": "amd64"}},
            {"platform": {"os": "linux", "architecture": "arm64"}},
        ]}
        result = subprocess.CompletedProcess([], 0, stdout=json.dumps(manifest))
        with patch.object(resolver.subprocess, "run", return_value=result):
            self.assertEqual(resolver.inspect_image("node:26.13.2-bookworm-slim"),
                             "node:26.13.2-bookworm-slim@sha256:" + "a" * 64)
            manifest["manifests"].pop()
            result.stdout = json.dumps(manifest)
            with self.assertRaises(ValueError):
                resolver.inspect_image("node:26.13.2-bookworm-slim")
            manifest["digest"] = "not-a-digest"
            result.stdout = json.dumps(manifest)
            with self.assertRaises(ValueError):
                resolver.inspect_image("node:26.13.2-bookworm-slim")

    def test_unavailable_upstream_metadata_does_not_fall_back_to_old_pins(self):
        with patch.object(resolver, "fetch", side_effect=TimeoutError("offline")), self.assertRaises(TimeoutError):
            resolver.resolve(self.root)


if __name__ == "__main__":
    unittest.main()
