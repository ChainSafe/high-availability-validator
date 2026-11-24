import {LogLevels} from "@lodestar/logger";
import {SecretSource} from "../bundle/secretSource.js";
import {EnclaveLaunchConfig, LaunchCredentials} from "./protocol.js";

// The launch config as the signer receives it (05, 06). It comes from the untrusted forwarder:
// every field is checked, and nothing in it can weaken the signer. Security-relevant settings
// are in the bundle.

const FIELDS = ["tee", "bundleUris", "files", "api", "metrics", "logLevel", "history", "credentials"];
const MAX_BUNDLES = 64;
const MAX_URI_LENGTH = 2048;
/** A bundle is at most 64 MiB (04) */
const MAX_FILE_BASE64_LENGTH = Math.ceil((64 * 1024 * 1024) / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Access keys and session tokens are printable ASCII without spaces; they go into HTTP headers */
const CREDENTIAL = /^[\x21-\x7e]{1,8192}$/;

export function parseEnclaveLaunchConfig(value: unknown): EnclaveLaunchConfig {
  const config = object(value, "launch config", FIELDS);
  const {tee, bundleUris, files, logLevel} = config;
  if (typeof tee !== "string") throw new Error("Launch config tee must be a string");
  // None is valid here: the probe image takes none. The signer refuses to boot without one.
  if (!Array.isArray(bundleUris) || bundleUris.length > MAX_BUNDLES) {
    throw new Error(`Launch config bundleUris must list at most ${MAX_BUNDLES} URIs`);
  }
  for (const uri of bundleUris) assertUri(uri);
  if (!Array.isArray(files) || files.length > MAX_BUNDLES) {
    throw new Error(`Launch config files must list at most ${MAX_BUNDLES} files`);
  }
  const parsedFiles = files.map((file) => {
    const {uri, bytes} = object(file, "launch config file", ["uri", "bytes"]);
    assertUri(uri);
    if (typeof bytes !== "string" || bytes.length > MAX_FILE_BASE64_LENGTH || !BASE64.test(bytes)) {
      throw new Error("Launch config file bytes must be base64 of at most 64 MiB");
    }
    return {uri: uri as string, bytes};
  });
  if (typeof logLevel !== "string" || !(LogLevels as string[]).includes(logLevel)) {
    throw new Error("Launch config logLevel is not a log level");
  }
  const api = object(config.api, "launch config api", ["port"]);
  const metrics = object(config.metrics, "launch config metrics", ["enabled", "port"]);
  const history = object(config.history, "launch config history", ["enabled", "retentionDays"]);
  if (typeof metrics.enabled !== "boolean") throw new Error("Launch config metrics.enabled must be a boolean");
  if (typeof history.enabled !== "boolean") throw new Error("Launch config history.enabled must be a boolean");
  const retentionDays = history.retentionDays;
  if (typeof retentionDays !== "number" || !Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error("Launch config history.retentionDays must be a non-negative number");
  }
  const launch: EnclaveLaunchConfig = {
    tee,
    bundleUris: bundleUris as string[],
    files: parsedFiles,
    api: {port: port(api.port, "api.port")},
    metrics: {enabled: metrics.enabled, port: port(metrics.port, "metrics.port")},
    logLevel,
    history: {enabled: history.enabled, retentionDays},
  };
  if (config.credentials !== undefined) launch.credentials = credentials(config.credentials);
  return launch;
}

function credentials(value: unknown): LaunchCredentials {
  const {accessKeyId, secretAccessKey, sessionToken} = object(value, "launch config credentials", [
    "accessKeyId",
    "secretAccessKey",
    "sessionToken",
  ]);
  for (const field of [accessKeyId, secretAccessKey, sessionToken]) {
    // Never echo a value: these are credentials
    if (typeof field !== "string" || !CREDENTIAL.test(field)) {
      throw new Error("Launch config credentials must be three printable strings");
    }
  }
  return {
    accessKeyId: accessKeyId as string,
    secretAccessKey: secretAccessKey as string,
    sessionToken: sessionToken as string,
  };
}

/**
 * Bundles the forwarder read from its disk and sent along (04 "Secret sources"). A bundle is
 * authenticated ciphertext: a forwarder that sends other bytes only makes decryption fail.
 */
export class LaunchFilesSource implements SecretSource {
  private readonly files = new Map<string, string>();

  constructor(files: EnclaveLaunchConfig["files"]) {
    for (const file of files) this.files.set(file.uri, file.bytes);
  }

  has(uri: string): boolean {
    return this.files.has(uri);
  }

  async fetch(uri: string): Promise<Uint8Array> {
    const bytes = this.files.get(uri);
    if (bytes === undefined) throw new Error(`The forwarder sent no bytes for bundle ${uri}`);
    return new Uint8Array(Buffer.from(bytes, "base64"));
  }
}

function object(value: unknown, name: string, fields: string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`The ${name} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw new Error(`The ${name} has an unknown field`);
  }
  return value as Record<string, unknown>;
}

function assertUri(uri: unknown): void {
  if (typeof uri !== "string" || uri.length === 0 || uri.length > MAX_URI_LENGTH) {
    throw new Error(`A launch config bundle URI must be a string of at most ${MAX_URI_LENGTH} characters`);
  }
}

function port(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 65535) {
    throw new Error(`Launch config ${name} must be a port number`);
  }
  return value;
}
