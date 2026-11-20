import {constants, createHash, generateKeyPairSync, privateDecrypt} from "node:crypto";
import {GetSecretValueCommand} from "@aws-sdk/client-secrets-manager";
import {GetParameterCommand} from "@aws-sdk/client-ssm";
import {describe, expect, it, vi} from "vitest";
import {AwsKmsKeyRelease, OfflineAwsKmsKeyRelease} from "../../../src/bundle/awsKeyRelease.js";
import {AwsSecretsManagerSource, AwsSsmSecretSource, parseAwsSecretUri} from "../../../src/bundle/awsSecretSource.js";
import {createBundle, decryptBundle, loadBundles, selectKeyRelease} from "../../../src/bundle/index.js";

const keyArn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111";
const header = {type: "aws-kms", keyArn, encryptionAlgorithm: "RSAES_OAEP_SHA_256"};

describe("AWS secret sources (injected clients only)", () => {
  it("reads an immutable Secrets Manager version without treating service decryption as bundle decryption", async () => {
    const send = vi.fn().mockResolvedValue({SecretString: '{"version":1}'});
    const source = new AwsSecretsManagerSource({send});
    const version = "a".repeat(32);
    expect(new TextDecoder().decode(await source.fetch(`awssm://us-east-1/signer/keys?version=${version}`))).toBe(
      '{"version":1}'
    );
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetSecretValueCommand);
    expect(send.mock.calls[0][0].input).toEqual({SecretId: "signer/keys", VersionId: version});
  });

  it("supports binary envelopes and rejects absent or oversized responses", async () => {
    const send = vi.fn().mockResolvedValue({SecretBinary: new Uint8Array([1, 2])});
    const source = new AwsSecretsManagerSource({send});
    expect(await source.fetch("awssm://us-east-1/signer/keys")).toEqual(new Uint8Array([1, 2]));
    for (const response of [{}, {SecretString: ""}, {SecretBinary: new Uint8Array(65537)}]) {
      send.mockResolvedValue(response);
      await expect(source.fetch("awssm://us-east-1/signer/keys")).rejects.toThrow("empty or oversized");
    }
  });

  it("decrypts only the outer SSM layer and requests an exact parameter version", async () => {
    const send = vi.fn().mockResolvedValue({Parameter: {Type: "SecureString", Value: "inner-envelope"}});
    const source = new AwsSsmSecretSource({send});
    expect(new TextDecoder().decode(await source.fetch("ssm://us-east-1/signer/secrets/tls?version=7"))).toBe(
      "inner-envelope"
    );
    expect(send.mock.calls[0][0]).toBeInstanceOf(GetParameterCommand);
    expect(send.mock.calls[0][0].input).toEqual({Name: "/signer/secrets/tls:7", WithDecryption: true});
  });

  it("rejects plaintext parameter types and oversized SSM envelopes", async () => {
    const send = vi.fn().mockResolvedValue({Parameter: {Type: "String", Value: "not-secure"}});
    const source = new AwsSsmSecretSource({send});
    await expect(source.fetch("ssm://us-east-1/signer/tls")).rejects.toThrow("SecureString");
    send.mockResolvedValue({Parameter: {Type: "SecureString", Value: "x".repeat(8193)}});
    await expect(source.fetch("ssm://us-east-1/signer/tls")).rejects.toThrow("oversized");
  });

  it.each([
    "ssm://user:password@us-east-1/signer/keys",
    "ssm://us-east-1:443/signer/keys",
    "ssm://example.com/signer/keys",
    "ssm://us-east-1/signer/keys?endpoint=http://localhost",
    "ssm://us-east-1/signer/keys?version=latest",
    "ssm://us-east-1/signer/keys?version=1&version=2",
    "ssm://us-east-1/signer/keys#fragment",
    "ssm://us-east-1/signer/keys%3Alatest",
  ])("rejects ambiguous or endpoint-changing URI %s", (uri) => {
    expect(() => parseAwsSecretUri(uri, "ssm")).toThrow();
  });

  it("does not accept a decrypted plaintext payload or an unpublished marker as a bundle", async () => {
    const send = vi.fn();
    const source = new AwsSsmSecretSource({send});
    for (const value of ["UNPUBLISHED", JSON.stringify({keys: [], store: {type: "memory"}})]) {
      send.mockResolvedValue({Parameter: {Type: "SecureString", Value: value}});
      await expect(
        loadBundles({uris: ["ssm://us-east-1/signer/tls"], tee: "none", secretSource: () => source})
      ).rejects.toThrow();
    }
  });

  it("does not echo accidentally embedded credentials in loader errors", async () => {
    const send = vi.fn();
    const source = new AwsSsmSecretSource({send});
    const result = loadBundles({
      uris: ["ssm://user:accidental-password@us-east-1/signer/tls"],
      tee: "none",
      secretSource: () => source,
    });
    await expect(result).rejects.toThrow("Bundle AWS source 1: Invalid AWS bundle URI");
    await expect(result).rejects.not.toThrow("accidental-password");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("offline KMS public-key wrapping", () => {
  const {publicKey, privateKey} = generateKeyPairSync("rsa", {modulusLength: 4096});
  const pem = publicKey.export({type: "spki", format: "pem"}).toString();
  const fingerprint = createHash("sha256")
    .update(publicKey.export({type: "spki", format: "der"}))
    .digest("hex");

  it("encrypts an envelope offline that can be decrypted with the corresponding private key", async () => {
    const release = new OfflineAwsKmsKeyRelease(pem, fingerprint);
    const payload = {keys: [{scheme: "bls12381" as const, secretKey: `0x${"12".repeat(32)}`}]};
    const bundle = await createBundle(payload, release, header);
    expect(bundle.encryptedDataKey).toHaveLength(684); // RSA-4096 ciphertext, base64
    expect(JSON.stringify(bundle)).not.toContain(payload.keys[0].secretKey);
    const restored = await decryptBundle(new TextEncoder().encode(JSON.stringify(bundle)), () => ({
      type: "aws-kms",
      evidenceFormats: [],
      unwrap: async (_header, ciphertext) =>
        privateDecrypt({key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"}, ciphertext),
    }));
    expect(restored).toEqual(payload);
    await expect(release.unwrap()).rejects.toThrow("cannot decrypt");
  });

  it("requires an independently pinned public key and a fixed KMS key ARN", async () => {
    expect(() => new OfflineAwsKmsKeyRelease(pem, "00".repeat(32))).toThrow("fingerprint");
    const release = new OfflineAwsKmsKeyRelease(pem, fingerprint);
    await expect(release.wrap({...header, keyArn: "alias/mutable"}, new Uint8Array(32))).rejects.toThrow("identifier");
    await expect(
      release.wrap({...header, encryptionAlgorithm: "RSAES_OAEP_SHA_1"}, new Uint8Array(32))
    ).rejects.toThrow("algorithm");
  });

  it("selects ordinary KMS only for trusted-host mode, never as a TEE fallback", () => {
    expect(selectKeyRelease("aws-kms", "none")).toBeInstanceOf(AwsKmsKeyRelease);
    for (const tee of ["nitro", "mock", "azure"]) {
      expect(() => selectKeyRelease("aws-kms", tee)).toThrow("not available");
    }
  });

  it("validates KMS plaintext length and key identity, clearing invalid key bytes", async () => {
    const bad = new Uint8Array(31).fill(42);
    const send = vi.fn().mockResolvedValue({KeyId: keyArn, Plaintext: bad});
    const release = new AwsKmsKeyRelease({send});
    await expect(release.unwrap(header, new Uint8Array(512))).rejects.toThrow("invalid bundle data key");
    expect(bad.every((b) => b === 0)).toBe(true);
    const valid = new Uint8Array(32).fill(7);
    send.mockResolvedValue({KeyId: keyArn, Plaintext: valid});
    expect(await release.unwrap(header, new Uint8Array(512))).toBe(valid);
    expect(send.mock.calls[1][0].input).toMatchObject({KeyId: keyArn, EncryptionAlgorithm: "RSAES_OAEP_SHA_256"});
    send.mockResolvedValue({KeyId: keyArn.replace("11111111-", "22222222-"), Plaintext: valid});
    await expect(release.unwrap(header, new Uint8Array(512))).rejects.toThrow("invalid bundle data key");
    expect(valid.every((b) => b === 0)).toBe(true);
  });
});
