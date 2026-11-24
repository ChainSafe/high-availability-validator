import {constants, createHash, createPublicKey, generateKeyPairSync, privateDecrypt} from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {Keystore} from "@chainsafe/bls-keystore";
import {SecretKey} from "@chainsafe/blst";
import {toHex} from "@lodestar/utils";
import {
  ASYMMETRIC_ATTESTATION_HINT,
  AwsKmsKeyRelease,
  AwsKmsNitroKeyRelease,
  assertAwsKmsHeader,
  awsCredentialsFromEnv,
  awsKmsRegion,
  newAwsKmsHeader,
} from "../../../src/bundle/awsKms.js";
import {AwsKmsOfflineWrap, readKmsPublicKey} from "../../../src/bundle/awsKmsOffline.js";
import {
  BundlePayload,
  PassphraseKeyRelease,
  createBundle,
  loadBundles,
  selectKeyRelease,
} from "../../../src/bundle/index.js";
import {BundleCreateArgs, bundleCreate, bundleFingerprint} from "../../../src/cli/cmds/bundle.js";
import {NonePlatform} from "../../../src/platform/none.js";
import {encodeKmsEnvelope} from "../../utils/cms.js";
import {FakeKms, FakeKmsOptions, createFakeKms, fakeKmsKeyPair} from "../../utils/fakeKms.js";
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
  it("accepts a key ARN and the one algorithm", () => {
    const header = {type: "aws-kms", keyArn: KEY_ARN, encryptionAlgorithm: "RSAES_OAEP_SHA_256"};
    expect(assertAwsKmsHeader(header)).toEqual(header);
    expect(newAwsKmsHeader(KEY_ARN)).toEqual(header);
    expect(awsKmsRegion(newAwsKmsHeader(KEY_ARN))).toBe("us-east-1");
    // A multi-Region key
    const multiRegion = "arn:aws:kms:eu-central-1:111122223333:key/mrk-1234abcd12ab34cd56ef1234567890ab";
    expect(awsKmsRegion(newAwsKmsHeader(multiRegion))).toBe("eu-central-1");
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
  ])("refuses a keyArn that is %s", (_name, keyArn) => {
    expect(() => assertAwsKmsHeader({type: "aws-kms", keyArn, encryptionAlgorithm: "RSAES_OAEP_SHA_256"})).toThrow(
      "must be a key ARN"
    );
  });

  it("refuses any other algorithm", () => {
    for (const encryptionAlgorithm of ["RSAES_OAEP_SHA_1", "SYMMETRIC_DEFAULT", "", undefined, 1]) {
      expect(() => assertAwsKmsHeader({type: "aws-kms", keyArn: KEY_ARN, encryptionAlgorithm})).toThrow(
        "encryptionAlgorithm must be RSAES_OAEP_SHA_256"
      );
    }
  });

  it("refuses unknown fields and another type", () => {
    const header = {type: "aws-kms", keyArn: KEY_ARN, encryptionAlgorithm: "RSAES_OAEP_SHA_256"};
    expect(() => assertAwsKmsHeader({...header, endpoint: "https://evil.example"})).toThrow("unknown fields: endpoint");
    expect(() => assertAwsKmsHeader({...header, region: "us-east-1"})).toThrow("unknown fields: region");
    expect(() => assertAwsKmsHeader({...header, encryptionContext: {a: "b"}})).toThrow(
      "unknown fields: encryptionContext"
    );
    expect(() => assertAwsKmsHeader({...header, type: "passphrase"})).toThrow("type is not aws-kms");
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

  it("says which releases prove who made a bundle", () => {
    // Wrapping for KMS takes a public key; wrapping with a passphrase takes the passphrase
    expect(selectKeyRelease("aws-kms", "nitro", false, {platform: untrusted, credentials}).authenticatesMaker).toBe(
      false
    );
    expect(selectKeyRelease("aws-kms", "none", true, {platform: trusted, credentials}).authenticatesMaker).toBe(false);
    expect(selectKeyRelease("passphrase", "none", true).authenticatesMaker).toBe(true);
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

describe("the public key file and offline wrapping", () => {
  const {publicKey, privateKey} = fakeKmsKeyPair();
  const der = publicKey.export({type: "spki", format: "der"});
  const sha256 = createHash("sha256").update(der).digest("hex");
  const pem = publicKey.export({type: "spki", format: "pem"}) as string;
  /** What `aws kms get-public-key` prints (AWS CLI reference, example 1) */
  const cliOutput = (overrides: Record<string, unknown> = {}): Buffer =>
    Buffer.from(
      JSON.stringify(
        {
          KeyId: KEY_ARN,
          PublicKey: der.toString("base64"),
          CustomerMasterKeySpec: "RSA_4096",
          KeyUsage: "ENCRYPT_DECRYPT",
          EncryptionAlgorithms: ["RSAES_OAEP_SHA_1", "RSAES_OAEP_SHA_256"],
          ...overrides,
        },
        null,
        4
      )
    );

  it("reads all four forms to the same key and fingerprint", () => {
    const forms: [string, Uint8Array][] = [
      ["output of get-public-key", cliOutput()],
      ["DER", der],
      ["PEM", Buffer.from(pem)],
      ["base64 text", Buffer.from(`${der.toString("base64")}\n`)],
    ];
    for (const [name, file] of forms) {
      const read = readKmsPublicKey(file);
      expect(read.sha256, name).toBe(sha256);
      expect(read.publicKey.equals(publicKey), name).toBe(true);
    }
    expect(readKmsPublicKey(cliOutput()).keyArn).toBe(KEY_ARN);
    expect(readKmsPublicKey(der).keyArn).toBeUndefined();
    // The fingerprint is what `openssl dgst -sha256 public_key.der` prints
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a key KMS could not decrypt with", () => {
    expect(() => readKmsPublicKey(cliOutput({KeySpec: "RSA_2048"}))).toThrow("key spec must be RSA_4096");
    expect(() => readKmsPublicKey(cliOutput({CustomerMasterKeySpec: "RSA_3072"}))).toThrow("must be RSA_4096");
    expect(() => readKmsPublicKey(cliOutput({KeyUsage: "SIGN_VERIFY"}))).toThrow("key usage must be ENCRYPT_DECRYPT");
    expect(() => readKmsPublicKey(cliOutput({EncryptionAlgorithms: ["RSAES_OAEP_SHA_1"]}))).toThrow(
      "must support RSAES_OAEP_SHA_256"
    );
    const small = generateKeyPairSync("rsa", {modulusLength: 2048}).publicKey.export({type: "spki", format: "der"});
    expect(() => readKmsPublicKey(small)).toThrow("must be RSA-4096");
    const curve = generateKeyPairSync("ec", {namedCurve: "P-256"}).publicKey.export({type: "spki", format: "der"});
    expect(() => readKmsPublicKey(curve)).toThrow("must be RSA-4096");
  });

  it("refuses a file that is not exactly one public key", () => {
    expect(() => readKmsPublicKey(new Uint8Array(0))).toThrow("1 to 65536 bytes");
    expect(() => readKmsPublicKey(new Uint8Array(65537))).toThrow("1 to 65536 bytes");
    expect(() => readKmsPublicKey(Buffer.from("not a key"))).toThrow("does not hold a SubjectPublicKeyInfo");
    expect(() => readKmsPublicKey(Buffer.from("-----BEGIN RSA PRIVATE KEY-----\nAAAA\n"))).toThrow("not the output of");
    expect(() => readKmsPublicKey(Buffer.from("{"))).toThrow("not valid JSON");
    expect(() => readKmsPublicKey(Buffer.from('{"KeyId": "x"}'))).toThrow("no base64 PublicKey field");
    expect(() => readKmsPublicKey(Buffer.concat([der, Buffer.from([0])]))).toThrow(/more than, or another encoding/);
    expect(() => readKmsPublicKey(der.subarray(0, der.length - 1))).toThrow("does not hold a SubjectPublicKeyInfo");
  });

  it("wraps only with the public key whose fingerprint was given", async () => {
    const wrapper = new AwsKmsOfflineWrap(cliOutput(), sha256);
    expect(wrapper.sha256).toBe(sha256);
    const wrapped = await wrapper.wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY);
    expect(wrapped).toHaveLength(512);
    // What KMS does with RSAES_OAEP_SHA_256: SHA-256 as the hash and in MGF1, empty label
    const unwrapped = privateDecrypt(
      {key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"},
      wrapped
    );
    expect(Buffer.from(unwrapped)).toEqual(Buffer.from(DATA_KEY));
    // Randomised: the same key wrapped twice gives two ciphertexts
    expect(Buffer.from(await wrapper.wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY))).not.toEqual(Buffer.from(wrapped));

    const other = sha256.replace(/^./, sha256[0] === "0" ? "1" : "0");
    expect(() => new AwsKmsOfflineWrap(der, other)).toThrow("not the expected one. Do not use this file");
    expect(() => new AwsKmsOfflineWrap(der, sha256.toUpperCase())).toThrow("64 lower-case hex digits");
    expect(() => new AwsKmsOfflineWrap(der, "")).toThrow("64 lower-case hex digits");
  });

  it("refuses to wrap for another key than the file names, or a key of the wrong length", async () => {
    const wrapper = new AwsKmsOfflineWrap(cliOutput(), sha256);
    const otherArn = KEY_ARN.replace("1234abcd", "ffffffff");
    await expect(wrapper.wrap(newAwsKmsHeader(otherArn), DATA_KEY)).rejects.toThrow(`not of ${otherArn}`);
    await expect(wrapper.wrap(newAwsKmsHeader(KEY_ARN), new Uint8Array(16))).rejects.toThrow("wrong length");
    // A DER or PEM file names no key: the fingerprint alone ties it to one
    await expect(new AwsKmsOfflineWrap(der, sha256).wrap(newAwsKmsHeader(otherArn), DATA_KEY)).resolves.toHaveLength(
      512
    );
  });

  it("opens no connection and reads no AWS credentials", async () => {
    const connects = vi.spyOn(net.Socket.prototype, "connect");
    const read = new Set<string>();
    const realEnv = process.env;
    process.env = new Proxy(realEnv, {
      get: (target, name) => {
        if (typeof name === "string") read.add(name);
        return Reflect.get(target, name);
      },
    });
    try {
      await new AwsKmsOfflineWrap(cliOutput(), sha256).wrap(newAwsKmsHeader(KEY_ARN), DATA_KEY);
    } finally {
      process.env = realEnv;
      connects.mockRestore();
    }
    expect(connects).not.toHaveBeenCalled();
    expect([...read].filter((name) => name.startsWith("AWS_"))).toEqual([]);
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

  /** What `bundle create` does on the machine without a network: wrap to the public key */
  function wrap(server: FakeKms, dataKey = DATA_KEY): Promise<Uint8Array> {
    const wrapper = new AwsKmsOfflineWrap(Buffer.from(server.getPublicKeyOutput()), server.publicKeySha256);
    return wrapper.wrap(newAwsKmsHeader(server.keyArn), dataKey);
  }

  /** No form of the data key may appear in an error */
  function expectNoSecret(error: Error): void {
    const text = `${error.message} ${error.stack ?? ""} ${String((error.cause as Error | undefined)?.message ?? "")}`;
    expect(text).not.toContain(Buffer.from(DATA_KEY).toString("base64").slice(0, 12));
    expect(text).not.toContain(Buffer.from(DATA_KEY).toString("hex").slice(0, 12));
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
        EncryptionAlgorithm: "RSAES_OAEP_SHA_256",
        CiphertextBlob: Buffer.from(wrapped).toString("base64"),
        Recipient: {KeyEncryptionAlgorithm: "RSAES_OAEP_SHA_256"},
      });
      // Nothing else: in particular no encryption context, which KMS has none of for this key type
      expect(Object.keys(request?.body ?? {}).sort()).toEqual(
        ["CiphertextBlob", "EncryptionAlgorithm", "KeyId", "Recipient"].sort()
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
      // The files it could open are watched in `awsKmsConfigFiles.test.ts`.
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

    describe("if KMS does not support attestation with an asymmetric key (not verified)", () => {
      // Its documentation does not say. Whichever way a first run on hardware shows it, the
      // message must name the possibility.
      it("says so when KMS refuses the request", async () => {
        for (const refusal of [
          ["ValidationException", "Recipient is not supported for this key"],
          ["UnsupportedOperationException", "The operation is not supported for asymmetric keys"],
          ["AccessDeniedException", "not authorized to perform: kms:Decrypt"],
        ] as [string, string][]) {
          const server = await startKms({refuseRecipient: refusal});
          const release = new AwsKmsNitroKeyRelease({platform: platformFor(server), credentials, ca: server.ca});
          const error = await release.unwrap(newAwsKmsHeader(server.keyArn), await wrap(server)).catch((e) => e);
          expect(error.message).toContain(`AWS KMS Decrypt failed: ${refusal[0]}: ${refusal[1]}`);
          expect(error.message).toContain(ASYMMETRIC_ATTESTATION_HINT);
          expect(error.message).toContain("05a O15");
        }
      });

      it("says so when KMS ignores the document and answers in plaintext, or with nothing", async () => {
        const plaintext = await startKms({
          alterDecryptResponse: (response, {dataKey}) => ({
            KeyId: response.KeyId,
            Plaintext: dataKey.toString("base64"),
          }),
        });
        const first = new AwsKmsNitroKeyRelease({platform: platformFor(plaintext), credentials, ca: plaintext.ca});
        await expect(first.unwrap(newAwsKmsHeader(plaintext.keyArn), await wrap(plaintext))).rejects.toThrow(
          ASYMMETRIC_ATTESTATION_HINT
        );
        const nothing = await startKms({alterDecryptResponse: (response) => ({KeyId: response.KeyId})});
        const second = new AwsKmsNitroKeyRelease({platform: platformFor(nothing), credentials, ca: nothing.ca});
        const error = await second.unwrap(newAwsKmsHeader(nothing.keyArn), await wrap(nothing)).catch((e) => e);
        expect(error.message).toContain("returned no CiphertextForRecipient");
        expect(error.message).toContain(ASYMMETRIC_ATTESTATION_HINT);
      });

      it("does not say so for failures that have another cause", async () => {
        const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
        const other = newAwsKmsHeader(kms.keyArn.replace("1234abcd", "ffffffff"));
        const wrongKey = await release.unwrap(other, wrapped).catch((e) => e);
        expect(wrongKey.message).toContain("IncorrectKeyException");
        expect(wrongKey.message).not.toContain("O15");
        const noRoute = new AwsKmsNitroKeyRelease({platform: new UntrustedPlatform(), credentials, ca: kms.ca});
        const unreachable = await noRoute.unwrap(newAwsKmsHeader(kms.keyArn), wrapped).catch((e) => e);
        expect(unreachable.message).toContain("Forwarder refused");
        expect(unreachable.message).not.toContain("O15");
      });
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
      // 16 bytes encrypted to the public key by anyone: not a bundle data key
      const short = await encryptToKms(server, new Uint8Array(16).fill(7));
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

    it("fails on a wrapped key that was changed, or wrapped to another key", async () => {
      const release = new AwsKmsNitroKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
      const changed = Uint8Array.from(wrapped);
      changed[20] ^= 1;
      await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), changed)).rejects.toThrow(
        "AWS KMS Decrypt failed: InvalidCiphertextException"
      );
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
        release.unwrap({type: "aws-kms", keyArn: kms.keyArn, encryptionAlgorithm: "SYMMETRIC_DEFAULT"}, wrapped)
      ).rejects.toThrow("encryptionAlgorithm must be RSAES_OAEP_SHA_256");
      for (const length of [0, 256, 511, 513, 6144]) {
        await expect(release.unwrap(newAwsKmsHeader(kms.keyArn), new Uint8Array(length))).rejects.toThrow(
          "encryptedDataKey must be 512 bytes"
        );
      }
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
      expect(Object.keys(request?.body ?? {}).sort()).toEqual(["CiphertextBlob", "EncryptionAlgorithm", "KeyId"]);
      expect(request?.body).toMatchObject({KeyId: server.keyArn, EncryptionAlgorithm: "RSAES_OAEP_SHA_256"});
    });

    it("is denied by a key whose policy asks for attestation", async () => {
      const release = new AwsKmsKeyRelease({platform: platformFor(kms), credentials, ca: kms.ca});
      const error = await release.unwrap(newAwsKmsHeader(kms.keyArn), wrapped).catch((e) => e);
      expect(error.message).toContain("AWS KMS Decrypt failed: AccessDeniedException");
      // Nothing attested here: the note about attestation does not belong
      expect(error.message).not.toContain("O15");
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

  describe("bundle create offline, then loadBundles", () => {
    const secretKey = SecretKey.fromKeygen(new Uint8Array(32).fill(5));
    let dir: string;
    let publicKeyFile: string;
    let args: BundleCreateArgs;
    let made = 0;

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-kms-"));
      // What arrives on the removable medium: the output of `aws kms get-public-key`
      publicKeyFile = path.join(dir, "public-key.json");
      fs.writeFileSync(publicKeyFile, kms.getPublicKeyOutput());
      const keystores = path.join(dir, "keystores");
      fs.mkdirSync(keystores);
      const keystore = await Keystore.create("pass", secretKey.toBytes(), secretKey.toPublicKey().toBytes(), "", null, {
        function: "pbkdf2",
        params: {dklen: 32, c: 16, prf: "hmac-sha256", salt: "00".repeat(32)},
      });
      fs.writeFileSync(path.join(keystores, "keystore-1.json"), keystore.stringify());
      fs.writeFileSync(path.join(dir, "password.txt"), "pass\n");
      args = {
        out: "",
        force: false,
        "keyRelease.type": "aws-kms",
        "keyRelease.keyArn": kms.keyArn,
        "keyRelease.publicKey": publicKeyFile,
        "keyRelease.publicKeySha256": kms.publicKeySha256,
        "api.generateTokens": false,
        network: "hoodi",
        "store.type": "file",
        "store.dir": "/data",
        importKeystores: [keystores],
        importKeystoresPassword: path.join(dir, "password.txt"),
      };
    });

    afterAll(() => {
      fs.rmSync(dir, {recursive: true, force: true});
    });

    /** `bundle create` as on the machine without a network. Returns the bundle's path. */
    async function createBundleFile(overrides: Partial<BundleCreateArgs> = {}): Promise<string> {
      const out = path.join(dir, `bundle-${made++}.json`);
      vi.spyOn(console, "log").mockImplementation(() => {});
      await bundleCreate.handler?.({...args, out, ...overrides});
      return out;
    }

    it("makes the bundle with no connection and no AWS credentials", async () => {
      const connects = vi.spyOn(net.Socket.prototype, "connect");
      const read = new Set<string>();
      const realEnv = process.env;
      process.env = new Proxy(realEnv, {
        get: (target, name) => {
          if (typeof name === "string") read.add(name);
          return Reflect.get(target, name);
        },
      });
      const requests = kms.requests.length;
      let out: string;
      try {
        out = await createBundleFile();
      } finally {
        process.env = realEnv;
      }
      expect(connects).not.toHaveBeenCalled();
      expect(kms.requests).toHaveLength(requests);
      expect([...read].filter((name) => name.startsWith("AWS_"))).toEqual([]);

      expect(fs.statSync(out).mode & 0o777).toBe(0o600);
      const text = fs.readFileSync(out, "utf8");
      const file = JSON.parse(text);
      expect(file.keyRelease).toEqual({
        type: "aws-kms",
        keyArn: kms.keyArn,
        encryptionAlgorithm: "RSAES_OAEP_SHA_256",
      });
      // An RSA-4096 ciphertext
      expect(Buffer.from(file.encryptedDataKey, "base64")).toHaveLength(512);
      // Nothing of the payload is readable in the file, not even the public key
      expect(text).not.toContain(toHex(secretKey.toPublicKey().toBytes()).slice(2));
      // and nothing else was written next to it
      expect(fs.readdirSync(dir).sort()).toEqual(
        [path.basename(out), "keystores", "password.txt", "public-key.json"].sort()
      );
    });

    it("takes the public key in every form it can be carried in", async () => {
      const {publicKey} = fakeKmsKeyPair();
      const forms: Record<string, string | Buffer> = {
        "key.der": kms.publicKeyDer,
        "key.pem": publicKey.export({type: "spki", format: "pem"}),
        "key.b64": kms.publicKeyDer.toString("base64"),
      };
      for (const [name, content] of Object.entries(forms)) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, content);
        const out = await createBundleFile({"keyRelease.publicKey": file});
        expect(Buffer.from(JSON.parse(fs.readFileSync(out, "utf8")).encryptedDataKey, "base64")).toHaveLength(512);
        fs.rmSync(file);
        fs.rmSync(out);
      }
    });

    it("opens the bundle on an untrusted platform with one attested Decrypt", async () => {
      const out = await createBundleFile();
      const platform = platformFor(kms);
      const before = kms.requests.length;
      const config = await loadBundles({
        uris: [out],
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
      // The one call KMS saw is the attested Decrypt of exactly the wrapped key in the file
      expect(kms.requests).toHaveLength(before + 1);
      const request = kms.requests.at(-1);
      expect(request?.operation).toBe("Decrypt");
      expect(request?.body.CiphertextBlob).toBe(JSON.parse(fs.readFileSync(out, "utf8")).encryptedDataKey);
      expect(request?.body.Recipient).toBeDefined();
    });

    it("opens it on a trusted host with a plain Decrypt", async () => {
      const plain = await startKms({requireAttestation: false});
      const out = await createBundleFile();
      const platform = platformFor(plain);
      const config = await loadBundles({
        uris: [out],
        tee: "none",
        hostTrusted: true,
        context: {platform, credentials, ca: plain.ca},
      });
      expect(config.store).toEqual({type: "file", dir: "/data"});
      expect(plain.requests.at(-1)?.body.Recipient).toBeUndefined();
      expect(platform.attested).toEqual([]);
    });

    it("refuses two bundles before it contacts anything, in an enclave and on a trusted host", async () => {
      const first = await createBundleFile();
      // Made by whoever: the public key is all it takes. Here, a bundle with tokens of its own.
      const second = await createBundleFile({
        network: undefined,
        "store.type": undefined,
        "store.dir": undefined,
        importKeystores: undefined,
        importKeystoresPassword: undefined,
        "api.generateTokens": true,
      });
      const before = kms.requests.length;
      for (const hostTrusted of [false, true]) {
        const platform = platformFor(kms);
        const error = await loadBundles({
          uris: [first, second],
          tee: hostTrusted ? "none" : "nitro",
          hostTrusted,
          context: {platform, credentials, ca: kms.ca},
        }).catch((e) => e);
        expect(error.message).toContain(
          `Bundle ${first}: key release ${hostTrusted ? "aws-kms" : "aws-kms-nitro"} allows one bundle per start, and 2 were given`
        );
        expect(error.message).toContain("Anyone who holds the public key can make a bundle it opens");
        expect(error.message).toContain("Put everything in one bundle");
        expect(platform.dialed).toEqual([]);
        expect(platform.attested).toEqual([]);
      }
      expect(kms.requests).toHaveLength(before);
    });

    it("refuses an aws-kms bundle next to a passphrase bundle too", async () => {
      // The passphrase bundle proves its maker; the other one could be anyone's
      const kmsBundle = await createBundleFile();
      const passphrase = new PassphraseKeyRelease(() => "correct horse");
      const payload: BundlePayload = {api: {auth: {signing: ["aa".repeat(32)]}}};
      const passphraseBundle = path.join(dir, "passphrase.json");
      fs.writeFileSync(
        passphraseBundle,
        JSON.stringify(await createBundle(payload, passphrase, PassphraseKeyRelease.newHeader(14)))
      );
      const platform = platformFor(kms);
      for (const uris of [
        [passphraseBundle, kmsBundle],
        [kmsBundle, passphraseBundle],
      ]) {
        await expect(
          loadBundles({
            uris,
            tee: "none",
            hostTrusted: true,
            context: {platform, credentials, ca: kms.ca},
            keyRelease: (type, tee, context) =>
              type === "passphrase" ? passphrase : selectKeyRelease(type, tee, true, context),
          })
        ).rejects.toThrow(`Bundle ${kmsBundle}: key release aws-kms allows one bundle per start, and 2 were given`);
      }
      expect(platform.dialed).toEqual([]);
    });

    it("does not open it where the key policy asks for attestation and the host is merely trusted", async () => {
      const out = await createBundleFile();
      await expect(
        loadBundles({
          uris: [out],
          tee: "none",
          hostTrusted: true,
          context: {platform: platformFor(kms), credentials, ca: kms.ca},
        })
      ).rejects.toThrow(`Bundle ${out}: AWS KMS Decrypt failed: AccessDeniedException`);
    });

    it("does not open it without credentials, or on a platform KMS cannot attest", async () => {
      const out = await createBundleFile();
      const platform = platformFor(kms, "mock");
      await expect(
        loadBundles({uris: [out], tee: "mock", hostTrusted: false, context: {platform, credentials, ca: kms.ca}})
      ).rejects.toThrow("needs nitro-cose attestation, this platform gives mock");
      await expect(loadBundles({uris: [out], tee: "nitro", hostTrusted: false, context: {platform}})).rejects.toThrow(
        "needs AWS credentials"
      );
      expect(platform.dialed).toEqual([]);
    });

    it("fails closed on a bundle whose payload was changed after it was made", async () => {
      const out = await createBundleFile();
      const file = JSON.parse(fs.readFileSync(out, "utf8"));
      const ciphertext = Buffer.from(file.ciphertext, "base64");
      ciphertext[0] ^= 1;
      fs.writeFileSync(out, JSON.stringify({...file, ciphertext: ciphertext.toString("base64")}));
      await expect(
        loadBundles({
          uris: [out],
          tee: "nitro",
          hostTrusted: false,
          context: {platform: platformFor(kms), credentials, ca: kms.ca},
        })
      ).rejects.toThrow("wrong key or modified bundle");
    });

    it("checks the key flags before it writes anything", async () => {
      const files = fs.readdirSync(dir);
      for (const missing of ["keyRelease.keyArn", "keyRelease.publicKey", "keyRelease.publicKeySha256"] as const) {
        await expect(createBundleFile({[missing]: undefined})).rejects.toThrow(
          "needs --keyRelease.keyArn, --keyRelease.publicKey and --keyRelease.publicKeySha256"
        );
      }
      await expect(createBundleFile({"keyRelease.keyArn": "alias/signer"})).rejects.toThrow("must be a key ARN");
      // The file names the key it came from: a bundle for another key could never be opened
      await expect(createBundleFile({"keyRelease.keyArn": kms.keyArn.replace("1234abcd", "ffffffff")})).rejects.toThrow(
        "Public key file is of KMS key"
      );
      // The fingerprint that was typed in is not the file's: the file is not used
      await expect(createBundleFile({"keyRelease.publicKeySha256": "00".repeat(32)})).rejects.toThrow(
        "not the expected one. Do not use this file"
      );
      await expect(createBundleFile({"keyRelease.type": "passphrase"})).rejects.toThrow(
        "needs --keyRelease.type aws-kms"
      );
      expect(fs.readdirSync(dir)).toEqual(files);
    });

    it("prints the fingerprint to compare, from any form of the public key", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const der = path.join(dir, "fingerprint.der");
      fs.writeFileSync(der, kms.publicKeyDer);
      expect(await bundleFingerprint.handler?.({publicKey: publicKeyFile})).toEqual({sha256: kms.publicKeySha256});
      expect(await bundleFingerprint.handler?.({publicKey: der})).toEqual({sha256: kms.publicKeySha256});
      const printed = log.mock.calls.flat().join("\n");
      expect(printed).toContain(`SHA-256 of the DER public key: ${kms.publicKeySha256}`);
      expect(printed).toContain(kms.keyArn);
      fs.rmSync(der);
    });
  });

  /** RSA-OAEP of anything to the KMS key's public key: what anyone who has that key can do */
  async function encryptToKms(server: FakeKms, plaintext: Uint8Array): Promise<Uint8Array> {
    const {publicEncrypt} = await import("node:crypto");
    const publicKey = createPublicKey({key: server.publicKeyDer, format: "der", type: "spki"});
    return publicEncrypt({key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"}, plaintext);
  }
});
