import {DecryptCommand, KMSClient} from "@aws-sdk/client-kms";
import {NodeHttpHandler} from "@smithy/node-http-handler";
import {afterAll, beforeAll, describe, expect, it, vi} from "vitest";
import {AwsKmsNitroKeyRelease, newAwsKmsHeader} from "../../../src/bundle/awsKms.js";
import {AwsKmsOfflineWrap} from "../../../src/bundle/awsKmsOffline.js";
import {createHttpsAgent} from "../../../src/platform/transport.js";
import {FakeKms, createFakeKms} from "../../utils/fakeKms.js";
import {UntrustedPlatform} from "../../utils/mock/untrustedPlatform.js";

// The AWS library can take settings from two files, `~/.aws/config` and `~/.aws/credentials`,
// or wherever AWS_CONFIG_FILE and AWS_SHARED_CREDENTIALS_FILE point. The signer's KMS client
// must open neither: a setting found there could redirect it, and in an enclave there is no
// home directory. This file is on its own because the recorder has to be in place before the
// library is loaded: the library keeps its own reference to `readFile` from that moment.

/** Every path given to `fs/promises.readFile` since before any import of this file ran */
const filesRead = await vi.hoisted(async () => {
  const {createRequire, syncBuiltinESMExports} = await import("node:module");
  const fsPromises = createRequire(import.meta.url)("node:fs/promises") as typeof import("node:fs/promises");
  const paths: string[] = [];
  const readFile = fsPromises.readFile;
  fsPromises.readFile = ((...args: Parameters<typeof readFile>) => {
    paths.push(String(args[0]));
    return readFile(...args);
  }) as typeof readFile;
  // Modules that import `readFile` by name get the recorder too
  syncBuiltinESMExports();
  return paths;
});

const CONFIG_FILE = "/nonexistent/aws-config-tripwire";
const CREDENTIALS_FILE = "/nonexistent/aws-credentials-tripwire";
const isAwsFile = (file: string): boolean => file.includes("tripwire") || file.includes("/.aws/");

describe("the KMS client and the AWS configuration files", () => {
  const credentials = {
    accessKeyId: "ASIAFAKEFAKEFAKEFAKE",
    secretAccessKey: "fake/secret/access/key/for/tests/only000",
    sessionToken: "FakeSessionTokenForTestsOnly//////////0123456789",
  };
  let kms: FakeKms;

  beforeAll(async () => {
    vi.stubEnv("AWS_CONFIG_FILE", CONFIG_FILE);
    vi.stubEnv("AWS_SHARED_CREDENTIALS_FILE", CREDENTIALS_FILE);
    kms = await createFakeKms({credentials});
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await kms.close();
  });

  it("opens no AWS configuration file, on the first signed request or later", async () => {
    const platform = new UntrustedPlatform({routes: {[`${kms.host}:443`]: {host: "127.0.0.1", port: kms.port}}});
    const header = newAwsKmsHeader(kms.keyArn);
    const wrapped = await new AwsKmsOfflineWrap(kms.publicKeyDer, kms.publicKeySha256).wrap(
      header,
      new Uint8Array(32).fill(3)
    );

    // The signer's client: this is the first request the library signs in this process
    const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
    await release.unwrap(header, wrapped);
    await release.unwrap(header, wrapped);
    expect(kms.requests).toHaveLength(2);
    expect(filesRead.filter(isAwsFile)).toEqual([]);

    // The recorder does see such reads: the same client without the one setting the library
    // looks up only when it signs opens both files
    const client = new KMSClient({
      region: kms.region,
      endpoint: `https://${kms.host}`,
      credentials,
      requestHandler: new NodeHttpHandler({httpsAgent: createHttpsAgent(platform, {ca: kms.ca})}),
      maxAttempts: 1,
      retryMode: "standard",
      defaultsMode: "standard",
      authSchemePreference: ["sigv4"],
      useFipsEndpoint: false,
      useDualstackEndpoint: false,
      userAgentAppId: async () => undefined,
    });
    try {
      await client.send(
        new DecryptCommand({KeyId: kms.keyArn, CiphertextBlob: wrapped, EncryptionAlgorithm: "RSAES_OAEP_SHA_256"})
      );
    } finally {
      client.destroy();
    }
    expect(filesRead.filter(isAwsFile).sort()).toEqual([CONFIG_FILE, CREDENTIALS_FILE]);
  });
});
