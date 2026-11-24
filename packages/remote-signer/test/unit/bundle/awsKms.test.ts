import {createPublicKey, generateKeyPairSync} from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {KMSClient} from "@aws-sdk/client-kms";
import {NodeHttpHandler} from "@smithy/node-http-handler";
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {toHex} from "@lodestar/utils";
import {
  AWS_KMS_ENCRYPTION_CONTEXT,
  AwsKmsKeyRelease,
  AwsKmsNitroKeyRelease,
  assertAwsKmsHeader,
  awsCredentialsFromEnv,
  newAwsKmsHeader,
} from "../../../src/bundle/awsKms.js";
import {AwsKmsWrap} from "../../../src/bundle/awsKmsWrap.js";
import {PassphraseKeyRelease, loadBundles, parseBundleFile, selectKeyRelease} from "../../../src/bundle/index.js";
import {BundleCreateArgs, createBundleCreateCommand} from "../../../src/cli/cmds/bundle.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {createHttpsAgent} from "../../../src/platform/transport.js";
import {encodeKmsEnvelope} from "../../utils/cms.js";
import {FakeKms, FakeKmsOptions, createFakeKms} from "../../utils/fakeKms.js";
import {decodeFakeNitroDocument} from "../../utils/mock/nitroDocument.js";
import {UntrustedPlatform} from "../../utils/mock/untrustedPlatform.js";

const KEY_ARN = "arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab";
/** Made up, in the shape of an instance role's temporary credentials. They open nothing. */
const credentials = {
  accessKeyId: "ASIAFAKEFAKEFAKEFAKE",
  secretAccessKey: "fake/secret/access/key/for/tests/only000",
  sessionToken: "FakeSessionTokenForTestsOnly//////////0123456789",
};
const DATA_KEY = Uint8Array.from({length: 32}, (_, i) => 0xa0 + i);

describe("aws-kms bundle header", () => {
  it("accepts a key ARN with its region", () => {
    expect(assertAwsKmsHeader({type: "aws-kms", keyId: KEY_ARN, region: "us-east-1"})).toEqual({
      type: "aws-kms",
      keyId: KEY_ARN,
      region: "us-east-1",
    });
    // A multi-Region key
    const multiRegion = "arn:aws:kms:eu-central-1:111122223333:key/mrk-1234abcd12ab34cd56ef1234567890ab";
    expect(newAwsKmsHeader(multiRegion)).toEqual({type: "aws-kms", keyId: multiRegion, region: "eu-central-1"});
    expect(newAwsKmsHeader(KEY_ARN, "us-east-1").region).toBe("us-east-1");
  });

  it.each([
    ["a bare key ID", "1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an alias name", "alias/signer"],
    ["an alias ARN", "arn:aws:kms:us-east-1:111122223333:alias/signer"],
    ["another partition", "arn:aws-cn:kms:cn-north-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["another service", "arn:aws:s3:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["a short account", "arn:aws:kms:us-east-1:1111:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an upper-case key ID", "arn:aws:kms:us-east-1:111122223333:key/1234ABCD-12ab-34cd-56ef-1234567890ab"],
    ["text after the key ID", `${KEY_ARN}/extra`],
    ["a newline after the key ID", `${KEY_ARN}\n`],
    ["a host in the region", "arn:aws:kms:evil.example:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["a dot in the region", "arn:aws:kms:us-east-1.evil:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an over-long ARN", `arn:aws:kms:us-${"east-".repeat(60)}1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab`],
    ["a number", 42],
    ["nothing", undefined],
  ])("refuses a keyId that is %s", (_name, keyId) => {
    expect(() => assertAwsKmsHeader({type: "aws-kms", keyId, region: "us-east-1"})).toThrow("must be a key ARN");
  });

  it("refuses a region that is not the key's", () => {
    for (const region of ["eu-west-1", "", undefined, 1, "us-east-1 ", "us-east-1.evil.example"]) {
      expect(() => assertAwsKmsHeader({type: "aws-kms", keyId: KEY_ARN, region})).toThrow(
        "region must be the region of the key ARN, us-east-1"
      );
    }
    expect(() => newAwsKmsHeader(KEY_ARN, "eu-west-1")).toThrow("region must be the region of the key ARN");
  });

  it("refuses unknown fields and another type", () => {
    expect(() =>
      assertAwsKmsHeader({type: "aws-kms", keyId: KEY_ARN, region: "us-east-1", endpoint: "https://evil.example"})
    ).toThrow("unknown fields: endpoint");
    expect(() =>
      assertAwsKmsHeader({type: "aws-kms", keyId: KEY_ARN, region: "us-east-1", encryptionContext: {a: "b"}})
    ).toThrow("unknown fields: encryptionContext");
    expect(() => assertAwsKmsHeader({type: "passphrase", keyId: KEY_ARN, region: "us-east-1"})).toThrow(
      "type is not aws-kms"
    );
  });
});

describe("awsCredentialsFromEnv", () => {
  it("reads the three variables and nothing else", () => {
    expect(
      awsCredentialsFromEnv({
        AWS_ACCESS_KEY_ID: "a",
        AWS_SECRET_ACCESS_KEY: "b",
        AWS_SESSION_TOKEN: "c",
        AWS_PROFILE: "p",
      })
    ).toEqual({accessKeyId: "a", secretAccessKey: "b", sessionToken: "c"});
    expect(awsCredentialsFromEnv({AWS_ACCESS_KEY_ID: "a", AWS_SECRET_ACCESS_KEY: "b"})).toEqual({
      accessKeyId: "a",
      secretAccessKey: "b",
      sessionToken: undefined,
    });
  });

  it("gives nothing when either required variable is missing", () => {
    expect(awsCredentialsFromEnv({})).toBeUndefined();
    expect(awsCredentialsFromEnv({AWS_ACCESS_KEY_ID: "a"})).toBeUndefined();
    expect(awsCredentialsFromEnv({AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "b"})).toBeUndefined();
    expect(awsCredentialsFromEnv({AWS_PROFILE: "default", AWS_SECRET_ACCESS_KEY: "b"})).toBeUndefined();
  });
});

describe("selectKeyRelease", () => {
  const untrusted = new UntrustedPlatform();
  const trusted = new NonePlatform();

  it("selects aws-kms-nitro for an aws-kms header where the host is not trusted", () => {
    const release = selectKeyRelease("aws-kms", "nitro", false, {platform: untrusted, credentials});
    expect(release).toBeInstanceOf(AwsKmsNitroKeyRelease);
    expect(release.type).toBe("aws-kms-nitro");
    expect(release.evidenceFormats).toEqual(["nitro-cose"]);
    expect(release.wrap).toBeUndefined();
  });

  it("selects the plain release where the host is trusted", () => {
    const release = selectKeyRelease("aws-kms", "none", true, {platform: trusted, credentials});
    expect(release).toBeInstanceOf(AwsKmsKeyRelease);
    expect(release.type).toBe("aws-kms");
    expect(release.evidenceFormats).toEqual([]);
  });

  it("decides by the host's trust, not by the platform's name", () => {
    // Called "none", but its host is not trusted: the data key must not arrive in the clear
    expect(selectKeyRelease("aws-kms", "none", false, {platform: untrusted, credentials})).toBeInstanceOf(
      AwsKmsNitroKeyRelease
    );
    expect(selectKeyRelease("aws-kms", "nitro", true, {platform: trusted, credentials})).toBeInstanceOf(
      AwsKmsKeyRelease
    );
  });

  it("refuses aws-kms without credentials or without a platform", () => {
    expect(() => selectKeyRelease("aws-kms", "nitro", false, {platform: untrusted})).toThrow("needs AWS credentials");
    expect(() => selectKeyRelease("aws-kms", "none", true, {credentials})).toThrow("needs AWS credentials");
    expect(() => selectKeyRelease("aws-kms", "none", true)).toThrow("needs AWS credentials");
  });

  it("keeps the passphrase rules and refuses everything else", () => {
    expect(selectKeyRelease("passphrase", "none", true)).toBeInstanceOf(PassphraseKeyRelease);
    expect(() => selectKeyRelease("passphrase", "nitro", false, {platform: untrusted, credentials})).toThrow(
      "passphrase is not available with --tee nitro"
    );
    for (const type of ["aws-kms-nitro", "gcp-kms", "AWS-KMS", ""]) {
      expect(() => selectKeyRelease(type, "nitro", false, {platform: untrusted, credentials})).toThrow(
        "is not available with --tee nitro"
      );
    }
  });
});

describe("AWS KMS key release against a fake KMS", () => {
  let kms: FakeKms;
  let wrapped: Uint8Array;
  const servers: FakeKms[] = [];

  /** A KMS of its own for a test that needs one that behaves differently */
  async function startKms(opts: Partial<FakeKmsOptions> = {}): Promise<FakeKms> {
    const server = await createFakeKms({credentials, requireAttestation: true, ...opts});
    servers.push(server);
    return server;
  }

  /** The platform a signer in an enclave would have: every connection is the forwarder's to route */
  function platformFor(server: FakeKms, evidenceFormat?: string): UntrustedPlatform {
    return new UntrustedPlatform({
      routes: {[`${server.host}:443`]: {host: "127.0.0.1", port: server.port}},
      evidenceFormat,
    });
  }

  /** What `bundle create` does on the operator's machine, against `server` */
  async function wrap(server: FakeKms, dataKey = DATA_KEY): Promise<Uint8Array> {
    const client = new KMSClient({
      region: server.region,
      endpoint: `https://${server.host}`,
      credentials,
      requestHandler: new NodeHttpHandler({httpsAgent: createHttpsAgent(platformFor(server), {ca: server.ca})}),
    });
    try {
      return await new AwsKmsWrap(client).wrap(newAwsKmsHeader(server.keyArn), dataKey);
    } finally {
      client.destroy();
    }
  }

  beforeAll(async () => {
    kms = await startKms();
    wrapped = await wrap(kms);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const server of servers) await server.close();
  });

  describe("aws-kms-nitro", () => {
    it("unwraps the data key through the platform, with the attestation document", async () => {
      const platform = platformFor(kms);
      // Every TCP connection this process opens while the release runs
      const connects = vi.spyOn(net.Socket.prototype, "connect");
      const before = {requests: kms.requests.length, connections: kms.connections()};

      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      const dataKey = await release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped);
      expect(Buffer.from(dataKey)).toEqual(Buffer.from(DATA_KEY));

      // One connection, to the name of the real endpoint, opened by the platform and by nothing else
      expect(platform.dialed).toEqual(["kms.us-east-1.amazonaws.com:443"]);
      expect(connects).toHaveBeenCalledTimes(1);
      expect(kms.connections() - before.connections).toBe(1);

      // The request KMS received
      expect(kms.requests).toHaveLength(before.requests + 1);
      const request = kms.requests.at(-1);
      expect(request?.operation).toBe("Decrypt");
      // Signed with the credentials that were handed in: the server checked the signature
      expect(request?.accessKeyId).toBe(credentials.accessKeyId);
      expect(request?.sessionToken).toBe(credentials.sessionToken);
      expect(request?.body).toMatchObject({
        KeyId: kms.keyArn,
        EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
        EncryptionContext: {"remote-signer-bundle": "1"},
        CiphertextBlob: Buffer.from(wrapped).toString("base64"),
        Recipient: {KeyEncryptionAlgorithm: "RSAES_OAEP_SHA_256"},
      });
      expect(Object.keys(request?.body ?? {}).sort()).toEqual(
        ["CiphertextBlob", "EncryptionAlgorithm", "EncryptionContext", "KeyId", "Recipient"].sort()
      );

      // The attestation document is the platform's, and the key in it is a fresh RSA-2048 key
      // in the form AWS's own client uses: DER SubjectPublicKeyInfo
      expect(platform.attested).toHaveLength(1);
      expect(platform.attested[0].nonce).toBeUndefined();
      const recipient = (request?.body.Recipient ?? {}) as {AttestationDocument: string};
      const document = decodeFakeNitroDocument(Buffer.from(recipient.AttestationDocument, "base64"));
      expect(Buffer.from(document.publicKey ?? [])).toEqual(Buffer.from(platform.attested[0].publicKey ?? []));
      const publicKey = createPublicKey({key: Buffer.from(document.publicKey ?? []), format: "der", type: "spki"});
      expect(publicKey.asymmetricKeyType).toBe("rsa");
      expect(publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);
      // 294 bytes: well inside the 1024 an attestation document can carry
      expect(document.publicKey).toHaveLength(294);
    });

    it("reads no AWS setting from the environment or the home directory", async () => {
      // The client's endpoint, retries and credentials are all given in code. Anything it looked
      // up by itself could redirect it; in an enclave there is no home directory to look in.
      const read = new Set<string>();
      const realEnv = process.env;
      process.env = new Proxy(realEnv, {
        get: (target, name) => {
          if (typeof name === "string") read.add(name);
          return Reflect.get(target, name);
        },
      });
      try {
        const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
        await release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped);
      } finally {
        process.env = realEnv;
      }
      const lookedUp = [...read].filter(
        (name) => name.startsWith("AWS_") || ["HOME", "USERPROFILE", "HOMEPATH"].includes(name)
      );
      // The library may read three switches that change neither where the request goes nor who
      // signs it: a default for socket timeouts, whether this is a Lambda function (for the user
      // agent), and whether to warn about an old Node.js. A new name here after an upgrade of
      // the library needs a look.
      const harmless = [
        "AWS_ENABLE_DEFAULT_SOCKET_TIMEOUT_2026",
        "AWS_LAMBDA_FUNCTION_NAME",
        "AWS_SDK_JS_NODE_VERSION_SUPPORT_WARNING_DISABLED",
      ];
      expect(lookedUp.filter((name) => !harmless.includes(name))).toEqual([]);
    });

    it("uses a new key pair for every call", async () => {
      const platform = platformFor(kms);
      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      await release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped);
      await release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped);
      expect(platform.attested).toHaveLength(2);
      expect(Buffer.from(platform.attested[0].publicKey ?? [])).not.toEqual(
        Buffer.from(platform.attested[1].publicKey ?? [])
      );
      // and a new connection: nothing is kept open after boot
      expect(platform.dialed).toHaveLength(2);
    });

    it("opens both content forms KMS has sent", async () => {
      const server = await startKms({
        alterDecryptResponse: (response, {dataKey}) => {
          // Re-encode for the same recipient, content as one string with its length stated
          const request = server.requests.at(-1)?.body.Recipient as {AttestationDocument: string};
          const der = decodeFakeNitroDocument(Buffer.from(request.AttestationDocument, "base64")).publicKey;
          const publicKey = createPublicKey({key: Buffer.from(der ?? []), format: "der", type: "spki"});
          const envelope = encodeKmsEnvelope(publicKey, dataKey, {content: "primitive"});
          return {...response, CiphertextForRecipient: Buffer.from(envelope).toString("base64")};
        },
      });
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      const dataKey = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server));
      expect(Buffer.from(dataKey)).toEqual(Buffer.from(DATA_KEY));
    });

    it("takes a null or empty Plaintext next to the envelope as absent", async () => {
      // "The Plaintext field in the response is null or empty" (KMS API reference, Decrypt)
      for (const plaintext of [null, ""]) {
        const server = await startKms({alterDecryptResponse: (response) => ({...response, Plaintext: plaintext})});
        const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
        const dataKey = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server));
        expect(Buffer.from(dataKey)).toEqual(Buffer.from(DATA_KEY));
      }
    });

    it("refuses a null answer where the envelope belongs", async () => {
      const server = await startKms({
        alterDecryptResponse: (response) => ({...response, CiphertextForRecipient: null}),
      });
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      await expect(release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server))).rejects.toThrow(
        "returned no CiphertextForRecipient"
      );
    });

    it("refuses a data key that arrives in plaintext", async () => {
      for (const keepEnvelope of [false, true]) {
        const server = await startKms({
          alterDecryptResponse: (response, {dataKey}) => ({
            KeyId: response.KeyId,
            Plaintext: dataKey.toString("base64"),
            ...(keepEnvelope ? {CiphertextForRecipient: response.CiphertextForRecipient} : {}),
          }),
        });
        const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
        const error = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server)).catch((e) => e);
        expect(error.message).toContain("returned the data key in plaintext to an attested request");
        expectNoSecret(error);
      }
    });

    it("refuses an answer with neither field", async () => {
      const server = await startKms({alterDecryptResponse: (response) => ({KeyId: response.KeyId})});
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      await expect(release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server))).rejects.toThrow(
        "returned no CiphertextForRecipient"
      );
    });

    it("refuses an answer for another key", async () => {
      const server = await startKms({
        alterDecryptResponse: (response) => ({
          ...response,
          KeyId: String(response.KeyId).replace("1234abcd", "ffffffff"),
        }),
      });
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      await expect(release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server))).rejects.toThrow(
        "answered for a different key"
      );
    });

    it("refuses an envelope encrypted to another key", async () => {
      const other = generateKeyPairSync("rsa", {modulusLength: 2048}).publicKey;
      const server = await startKms({
        alterDecryptResponse: (response, {dataKey}) => ({
          ...response,
          CiphertextForRecipient: Buffer.from(encodeKmsEnvelope(other, dataKey)).toString("base64"),
        }),
      });
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      const error = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server)).catch((e) => e);
      expect(error.message).toContain("is not encrypted to this signer's key");
      expectNoSecret(error);
    });

    it("refuses a malformed envelope and shows its outline, not its content", async () => {
      const server = await startKms({
        alterDecryptResponse: (response) => {
          const envelope = Buffer.from(String(response.CiphertextForRecipient), "base64");
          // An AES-128-CBC identifier where AES-256-CBC belongs
          const index = envelope.indexOf(Buffer.from("60864801650304012a", "hex"));
          envelope[index + 8] = 0x02;
          return {...response, CiphertextForRecipient: envelope.toString("base64")};
        },
      });
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      const error = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server)).catch((e) => e);
      expect(error.message).toContain("has a different content encryption algorithm (AES-256-CBC)");
      expect(error.message).toContain("Structure: 493 bytes: 0:30/open 2:06/9=2a864886f70d010703");
      expect(error.message).toContain("=608648016503040102");
      expectNoSecret(error);
    });

    it("refuses a released key of the wrong length", async () => {
      const server = await startKms();
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
      // 16 bytes wrapped by someone with kms:Encrypt: not a bundle data key
      const short = await wrapRaw(server, new Uint8Array(16).fill(7));
      await expect(release.unwrap(newAwsKmsHeader(server.keyArn), short)).rejects.toThrow(
        "released a bundle data key of the wrong length"
      );
    });

    it("stops before contacting KMS when the platform's evidence is not a Nitro document", async () => {
      const platform = platformFor(kms, "mock");
      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow(
        "needs nitro-cose attestation, this platform gives mock"
      );
      expect(platform.dialed).toEqual([]);
    });

    it("fails when the platform cannot attest", async () => {
      const platform = platformFor(kms);
      platform.attest = async () => {
        throw new Error("Platform none has no attestation");
      };
      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow("has no attestation");
      expect(platform.dialed).toEqual([]);
    });

    it("reports what KMS says when it denies the request", async () => {
      // Credentials KMS does not know: the signature check fails
      const release = new AwsKmsNitroKeyRelease({
        platform: platformFor(kms),
        credentials: {...credentials, secretAccessKey: "another/secret/access/key/for/tests/0000"},
        ca: kms.ca,
      });
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow(
        "AWS KMS Decrypt failed: IncompleteSignature: The request signature we calculated does not match"
      );
    });

    it("fails on a wrapped key that was changed, and on another encryption context", async () => {
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
      const changed = Uint8Array.from(wrapped);
      changed[20] ^= 1;
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), changed)).rejects.toThrow(
        "AWS KMS Decrypt failed: InvalidCiphertextException"
      );
      // Wrapped under the same key for another purpose: the context the signer sends does not match
      const foreign = await wrapRaw(kms, DATA_KEY, {purpose: "something else"});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), foreign)).rejects.toThrow("InvalidCiphertextException");
    });

    it("fails on a header that names another key", async () => {
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
      const other = newAwsKmsHeader(kms.keyArn.replace("1234abcd", "ffffffff"));
      await expect(release.unwrap(other, wrapped)).rejects.toThrow("AWS KMS Decrypt failed: IncorrectKeyException");
    });

    it("refuses a header or a wrapped key that cannot be sent", async () => {
      const platform = platformFor(kms);
      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      await expect(
        release.unwrap({type: "aws-kms", keyId: kms.keyArn, region: "kms.evil.example"}, wrapped)
      ).rejects.toThrow("region must be the region of the key ARN");
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), new Uint8Array(0))).rejects.toThrow("1 to 6144 bytes");
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), new Uint8Array(6145))).rejects.toThrow(
        "1 to 6144 bytes"
      );
      expect(platform.dialed).toEqual([]);
      expect(platform.attested).toEqual([]);
    });

    it("refuses a KMS whose certificate is not from the given roots", async () => {
      const other = await startKms();
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: other.ca});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow("AWS KMS Decrypt failed");
      // and without roots of its own it trusts the public ones, which did not sign the fake
      const defaults = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials});
      await expect(defaults.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow("AWS KMS Decrypt failed");
    });

    it("fails when the forwarder refuses the connection, without trying another way", async () => {
      const platform = new UntrustedPlatform();
      const connects = vi.spyOn(net.Socket.prototype, "connect");
      const release = new AwsKmsNitroKeyRelease({platform, credentials, ca: kms.ca});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow(
        "Forwarder refused kms.us-east-1.amazonaws.com:443"
      );
      expect(connects).not.toHaveBeenCalled();
      expect(new Set(platform.dialed)).toEqual(new Set(["kms.us-east-1.amazonaws.com:443"]));
    });
  });

  describe("aws-kms on a trusted host", () => {
    it("unwraps with a plain Decrypt through the platform", async () => {
      const server = await startKms({requireAttestation: false});
      const platform = platformFor(server);
      const release = new AwsKmsKeyRelease({platform, credentials, ca: server.ca});
      const dataKey = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server));
      expect(Buffer.from(dataKey)).toEqual(Buffer.from(DATA_KEY));
      expect(platform.dialed.at(-1)).toBe("kms.us-east-1.amazonaws.com:443");
      expect(platform.attested).toEqual([]);
      const request = server.requests.at(-1);
      expect(request?.body.Recipient).toBeUndefined();
      expect(request?.body).toMatchObject({KeyId: server.keyArn, EncryptionContext: AWS_KMS_ENCRYPTION_CONTEXT});
    });

    it("is denied by a key whose policy asks for attestation", async () => {
      const release = new AwsKmsKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped)).rejects.toThrow(
        "AWS KMS Decrypt failed: AccessDeniedException"
      );
    });

    it("refuses an answer without the data key, or for another key", async () => {
      const noKey = await startKms({requireAttestation: false, alterDecryptResponse: (r) => ({KeyId: r.KeyId})});
      const release = new AwsKmsKeyRelease({platform: platformFor(noKey), credentials, ca: noKey.ca});
      await expect(release.unwrap(newAwsKmsHeader(noKey.keyArn), await wrap(noKey))).rejects.toThrow(
        "returned a bundle data key of the wrong length"
      );
      const otherKey = await startKms({
        requireAttestation: false,
        alterDecryptResponse: (r) => ({...r, KeyId: String(r.KeyId).replace("1234abcd", "ffffffff")}),
      });
      const second = new AwsKmsKeyRelease({platform: platformFor(otherKey), credentials, ca: otherKey.ca});
      const error = await second.unwrap(newAwsKmsHeader(otherKey.keyArn), await wrap(otherKey)).catch((e) => e);
      expect(error.message).toContain("answered for a different key");
      expectNoSecret(error);
    });
  });

  describe("wrapping for bundle create", () => {
    it("sends the data key with the encryption context and the symmetric algorithm", async () => {
      const server = await startKms();
      const blob = await wrap(server);
      expect(blob.length).toBeGreaterThan(32);
      expect(server.requests.at(-1)).toMatchObject({
        operation: "Encrypt",
        body: {
          KeyId: server.keyArn,
          EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
          EncryptionContext: {"remote-signer-bundle": "1"},
          Plaintext: Buffer.from(DATA_KEY).toString("base64"),
        },
      });
    });

    it("refuses a data key of the wrong length and reports a KMS refusal", async () => {
      const send = vi.fn();
      const wrapper = new AwsKmsWrap({send});
      await expect(wrapper.wrap(newAwsKmsHeader(KEY_ARN), new Uint8Array(16))).rejects.toThrow("wrong length");
      expect(send).not.toHaveBeenCalled();
      const denied = Object.assign(new Error("not authorized to perform: kms:Encrypt"), {
        name: "AccessDeniedException",
      });
      send.mockRejectedValueOnce(denied);
      await expect(wrapper.wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY)).rejects.toThrow(
        "AWS KMS Encrypt failed: AccessDeniedException: not authorized to perform: kms:Encrypt"
      );
      send.mockResolvedValueOnce({KeyId: KEY_ARN.replace("1234abcd", "ffffffff"), CiphertextBlob: new Uint8Array(8)});
      await expect(wrapper.wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY)).rejects.toThrow("different key");
      send.mockResolvedValueOnce({KeyId: KEY_ARN});
      await expect(wrapper.wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY)).rejects.toThrow("no usable ciphertext");
    });
  });

  describe("bundle create, then loadBundles", () => {
    const secretKey = SecretKey.fromKeygen(new Uint8Array(32).fill(5));
    let dir: string;
    let args: BundleCreateArgs;

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-kms-"));
      const keystores = path.join(dir, "keystores");
      fs.mkdirSync(keystores);
      const keystore = await Keystore.create("pass", secretKey.toBytes(), secretKey.toPublicKey().toBytes(), "", null, {
        function: "pbkdf2",
        params: {dklen: 32, c: 16, prf: "hmac-sha256", salt: "00".repeat(32)},
      });
      fs.writeFileSync(path.join(keystores, "keystore-1.json"), keystore.stringify());
      fs.writeFileSync(path.join(dir, "password.txt"), "pass\n");
      args = {
        out: path.join(dir, "bundle.json"),
        force: true,
        "keyRelease.type": "aws-kms",
        "keyRelease.keyId": kms.keyArn,
        "api.generateTokens": false,
        network: "hoodi",
        "store.type": "file",
        "store.dir": "/data",
        importKeystores: [keystores],
        importKeystoresPassword: path.join(dir, "password.txt"),
      };
      vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterAll(() => {
      fs.rmSync(dir, {recursive: true, force: true});
    });

    /** `bundle create` with its KMS calls sent to the fake */
    async function createBundleFile(overrides: Partial<BundleCreateArgs> = {}): Promise<void> {
      const client = new KMSClient({
        region: kms.region,
        endpoint: `https://${kms.host}`,
        credentials,
        requestHandler: new NodeHttpHandler({httpsAgent: createHttpsAgent(platformFor(kms), {ca: kms.ca})}),
      });
      vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await createBundleCreateCommand({kmsClient: client}).handler?.({...args, ...overrides} as never);
      } finally {
        client.destroy();
      }
    }

    it("opens the bundle on an untrusted platform through the fake KMS", async () => {
      await createBundleFile();
      const file = JSON.parse(fs.readFileSync(args.out, "utf8"));
      expect(file.keyRelease).toEqual({type: "aws-kms", keyId: kms.keyArn, region: "us-east-1"});
      // Nothing of the payload is readable in the file, not even the public key
      expect(fs.readFileSync(args.out, "utf8")).not.toContain(toHex(secretKey.toPublicKey().toBytes()).slice(2));

      const platform = platformFor(kms);
      const config = await loadBundles({
        uris: [args.out],
        tee: platform.name,
        hostTrusted: platform.hostTrusted,
        context: {platform, credentials, ca: kms.ca},
      });
      expect(config.keys).toHaveLength(1);
      expect(config.keys[0]).toMatchObject({
        scheme: "bls12381",
        password: "pass",
        keystore: {pubkey: toHex(secretKey.toPublicKey().toBytes()).slice(2)},
      });
      expect(config.store).toEqual({type: "file", dir: "/data"});
      expect(platform.dialed).toEqual(["kms.us-east-1.amazonaws.com:443"]);
      expect(platform.attested).toHaveLength(1);
      // The last call KMS saw is the attested Decrypt of exactly the wrapped key in the file
      const request = kms.requests.at(-1);
      expect(request?.operation).toBe("Decrypt");
      expect(request?.body.CiphertextBlob).toBe(file.encryptedDataKey);
      expect(request?.body.Recipient).toBeDefined();
    });

    it("does not open it where the key policy asks for attestation and the host is merely trusted", async () => {
      await createBundleFile();
      const platform = platformFor(kms);
      await expect(
        loadBundles({uris: [args.out], tee: "none", hostTrusted: true, context: {platform, credentials, ca: kms.ca}})
      ).rejects.toThrow(`Bundle ${args.out}: AWS KMS Decrypt failed: AccessDeniedException`);
    });

    it("does not open it without credentials, or on a platform KMS cannot attest", async () => {
      await createBundleFile();
      const platform = platformFor(kms, "mock");
      await expect(
        loadBundles({uris: [args.out], tee: "mock", hostTrusted: false, context: {platform, credentials, ca: kms.ca}})
      ).rejects.toThrow("needs nitro-cose attestation, this platform gives mock");
      await expect(
        loadBundles({uris: [args.out], tee: "nitro", hostTrusted: false, context: {platform}})
      ).rejects.toThrow("needs AWS credentials");
      expect(platform.dialed).toEqual([]);
    });

    it("fails closed on a bundle whose payload was changed after wrapping", async () => {
      await createBundleFile();
      const file = JSON.parse(fs.readFileSync(args.out, "utf8"));
      const ciphertext = Buffer.from(file.ciphertext, "base64");
      ciphertext[0] ^= 1;
      fs.writeFileSync(args.out, JSON.stringify({...file, ciphertext: ciphertext.toString("base64")}));
      const platform = platformFor(kms);
      await expect(
        loadBundles({uris: [args.out], tee: "nitro", hostTrusted: false, context: {platform, credentials, ca: kms.ca}})
      ).rejects.toThrow("wrong key or modified bundle");
    });

    it("validates the key flags before doing anything", async () => {
      const requests = kms.requests.length;
      await expect(createBundleFile({"keyRelease.keyId": undefined})).rejects.toThrow("--keyRelease.keyId is required");
      await expect(createBundleFile({"keyRelease.keyId": "alias/signer"})).rejects.toThrow("must be a key ARN");
      await expect(createBundleFile({"keyRelease.region": "eu-west-1"})).rejects.toThrow("region must be the region");
      await expect(createBundleFile({"keyRelease.type": "passphrase"})).rejects.toThrow(
        "--keyRelease.keyId needs --keyRelease.type aws-kms"
      );
      expect(kms.requests).toHaveLength(requests);
    });

    it("parses back to the header it wrote", async () => {
      await createBundleFile({"keyRelease.region": "us-east-1"});
      const bundle = parseBundleFile(new Uint8Array(fs.readFileSync(args.out)));
      expect(assertAwsKmsHeader(bundle.keyRelease).keyId).toBe(kms.keyArn);
      expect(bundle.encryptedDataKey.length).toBeLessThanOrEqual(6144);
    });
  });

  /** `Encrypt` of anything under any context: what only a holder of `kms:Encrypt` can do */
  async function wrapRaw(
    server: FakeKms,
    plaintext: Uint8Array,
    context?: Record<string, string>
  ): Promise<Uint8Array> {
    const {EncryptCommand} = await import("@aws-sdk/client-kms");
    const client = new KMSClient({
      region: server.region,
      endpoint: `https://${server.host}`,
      credentials,
      requestHandler: new NodeHttpHandler({httpsAgent: createHttpsAgent(platformFor(server), {ca: server.ca})}),
    });
    try {
      const response = await client.send(
        new EncryptCommand({
          KeyId: server.keyArn,
          Plaintext: plaintext,
          EncryptionContext: context ?? {...AWS_KMS_ENCRYPTION_CONTEXT},
        })
      );
      return response.CiphertextBlob as Uint8Array;
    } finally {
      client.destroy();
    }
  }

  /** No form of the data key may appear in an error */
  function expectNoSecret(error: Error): void {
    const text = `${error.message} ${error.stack ?? ""} ${String((error.cause as Error | undefined)?.message ?? "")}`;
    expect(text).not.toContain(Buffer.from(DATA_KEY).toString("base64").slice(0, 12));
    expect(text).not.toContain(Buffer.from(DATA_KEY).toString("hex").slice(0, 12));
  }
});
