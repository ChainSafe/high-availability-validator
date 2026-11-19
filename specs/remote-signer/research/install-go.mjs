// Used only by the Linux research Dockerfile. Verify the official release manifest before extraction.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";

if (process.platform !== "linux") throw new Error("Install the research compiler only inside the Linux container");
const arch = {arm64: "arm64", x64: "amd64"}[process.arch];
if (!arch) throw new Error(`Unsupported research architecture ${process.arch}`);
const version = "go1.26.0";
const manifest = "/tmp/go-releases.json";
const archive = "/tmp/go-research.tar.gz";
const curl = (url, path) => execFileSync("curl", ["-4", "--fail", "--location", "--silent", "--show-error", "--max-time", "600", "--output", path, url], {stdio: "inherit"});
curl("https://go.dev/dl/?mode=json&include=all", manifest);
const release = JSON.parse(readFileSync(manifest, "utf8")).find((entry) => entry.version === version);
const file = release?.files.find((entry) => entry.filename === `${version}.linux-${arch}.tar.gz` && entry.kind === "archive");
if (!file || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("Missing official Go release/checksum");
curl(`https://go.dev/dl/${file.filename}`, archive);
const actual = createHash("sha256").update(readFileSync(archive)).digest("hex");
if (actual !== file.sha256) throw new Error("Go archive checksum mismatch");
execFileSync("tar", ["-C", "/usr/local", "-xzf", archive], {stdio: "inherit"});
process.stdout.write(`${file.filename} sha256:${actual}\n`);
