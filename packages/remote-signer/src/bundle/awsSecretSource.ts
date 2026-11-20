import {GetSecretValueCommand, SecretsManagerClient} from "@aws-sdk/client-secrets-manager";
import {GetParameterCommand, SSMClient} from "@aws-sdk/client-ssm";
import {SecretSource} from "./secretSource.js";

/** These clients remove only service encryption. Returned bytes must still be a bundle envelope. */
export class AwsSecretsManagerSource implements SecretSource {
  constructor(private readonly client?: Pick<SecretsManagerClient, "send">) {}

  async fetch(uri: string): Promise<Uint8Array> {
    const {region, name, version} = parseAwsSecretUri(uri, "awssm");
    const client = this.client ?? new SecretsManagerClient({region});
    try {
      const result = await client.send(new GetSecretValueCommand({SecretId: name, VersionId: version}));
      const bytes =
        result.SecretString !== undefined ? new TextEncoder().encode(result.SecretString) : result.SecretBinary;
      return requireBytes(bytes, 64 * 1024);
    } finally {
      if (this.client === undefined) (client as SecretsManagerClient).destroy();
    }
  }
}

export class AwsSsmSecretSource implements SecretSource {
  constructor(private readonly client?: Pick<SSMClient, "send">) {}

  async fetch(uri: string): Promise<Uint8Array> {
    const {region, name, version} = parseAwsSecretUri(uri, "ssm");
    const client = this.client ?? new SSMClient({region});
    try {
      const result = await client.send(
        new GetParameterCommand({
          Name: version === undefined ? name : `${name}:${version}`,
          WithDecryption: true,
        })
      );
      if (result.Parameter?.Type !== "SecureString") throw new Error("Bundle parameter must be a SecureString");
      const value = result.Parameter.Value;
      return requireBytes(value === undefined ? undefined : new TextEncoder().encode(value), 8 * 1024);
    } finally {
      if (this.client === undefined) (client as SSMClient).destroy();
    }
  }
}

function requireBytes(bytes: Uint8Array | undefined, limit: number): Uint8Array {
  if (bytes === undefined || bytes.length === 0 || bytes.length > limit) {
    throw new Error("Secret source returned an empty or oversized bundle");
  }
  return bytes;
}

/** Region is explicit. Arbitrary endpoints, credentials and mutable version labels are not URI options. */
export function parseAwsSecretUri(
  uri: string,
  scheme: "awssm" | "ssm"
): {region: string; name: string; version?: string} {
  const url = new URL(uri);
  if (
    url.protocol !== `${scheme}:` ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(url.hostname) ||
    [...url.searchParams.keys()].some((key) => key !== "version") ||
    url.searchParams.getAll("version").length > 1
  ) {
    throw new Error("Invalid AWS bundle URI");
  }
  const path = decodeURIComponent(url.pathname);
  const name = scheme === "ssm" ? path : path.slice(1);
  if (scheme === "ssm" ? !/^\/[a-zA-Z0-9_./-]+$/.test(name) : !/^[a-zA-Z0-9_/:+=.@-]+$/.test(name)) {
    throw new Error("Invalid AWS bundle source name");
  }
  const version = url.searchParams.get("version") ?? undefined;
  if (version !== undefined && !(scheme === "ssm" ? /^[1-9][0-9]*$/ : /^[a-zA-Z0-9-]{32,64}$/).test(version)) {
    throw new Error("Invalid AWS bundle version");
  }
  return {region: url.hostname, name, version};
}
