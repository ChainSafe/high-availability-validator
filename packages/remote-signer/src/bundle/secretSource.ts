import fs from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {AwsSecretsManagerSource, AwsSsmSecretSource} from "./awsSecretSource.js";

/** Fetches raw bundle file bytes (04). Dispatches on the URI scheme. */
export interface SecretSource {
  fetch(uri: string): Promise<Uint8Array>;
}

/** A bundle is a few keys and a certificate; anything larger is not a bundle */
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

/** `file://` URIs and plain paths */
export class FileSecretSource implements SecretSource {
  async fetch(uri: string): Promise<Uint8Array> {
    const filepath = bundleUriToPath(uri);
    const stat = await fs.stat(filepath);
    if (stat.size > MAX_BUNDLE_BYTES) throw new Error(`Bundle ${uri} is larger than ${MAX_BUNDLE_BYTES} bytes`);
    return new Uint8Array(await fs.readFile(filepath));
  }
}

export function bundleUriToPath(uri: string): string {
  if (uri.startsWith("file://")) return fileURLToPath(uri);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(uri)) throw new Error(`Unsupported bundle URI scheme: ${uri}`);
  return uri;
}

export function selectSecretSource(uri: string): SecretSource {
  if (uri.startsWith("awssm://")) return new AwsSecretsManagerSource();
  if (uri.startsWith("ssm://")) return new AwsSsmSecretSource();
  bundleUriToPath(uri);
  return new FileSecretSource();
}
