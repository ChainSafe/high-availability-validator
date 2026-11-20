import {describe, expect, it} from "vitest";
import {
  BundlePayload,
  PassphraseKeyRelease,
  createBundle,
  decryptBundle,
  loadBundles,
  parseBundleFile,
} from "../../../src/bundle/index.js";

const ROOT = `0x${"11".repeat(32)}`;
const SECRET_KEY = `0x${"01".repeat(32)}`;
// Lowest cost the release accepts: keeps the tests fast
const LOG_N = 14;

const payload: BundlePayload = {
  network: {genesisValidatorsRoot: ROOT, genesisTime: 1, chainConfig: "mainnet"},
  store: {type: "memory"},
  keys: [{scheme: "bls12381", secretKey: SECRET_KEY}],
};

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

async function makeBundle(p: BundlePayload, passphrase = "correct horse"): Promise<Uint8Array> {
  const release = new PassphraseKeyRelease(() => passphrase);
  return encode(await createBundle(p, release, PassphraseKeyRelease.newHeader(LOG_N)));
}

describe("bundle", () => {
  it("round-trips a payload through create and decrypt", async () => {
    const bytes = await makeBundle(payload);
    const release = new PassphraseKeyRelease(() => "correct horse");
    expect(await decryptBundle(bytes, () => release)).toEqual(payload);
  });

  it("does not contain the secret key in the bundle file", async () => {
    const text = new TextDecoder().decode(await makeBundle(payload));
    expect(text).not.toContain(SECRET_KEY.slice(2));
  });

  it("rejects a wrong passphrase", async () => {
    const bytes = await makeBundle(payload);
    const release = new PassphraseKeyRelease(() => "wrong");
    await expect(decryptBundle(bytes, () => release)).rejects.toThrow("wrong key or modified bundle");
  });

  it("rejects a missing passphrase", async () => {
    const bytes = await makeBundle(payload);
    const release = new PassphraseKeyRelease(() => undefined);
    await expect(decryptBundle(bytes, () => release)).rejects.toThrow("passphrase is not set");
  });

  it.each(["ciphertext", "nonce", "encryptedDataKey"] as const)("rejects a modified %s", async (field) => {
    const file = JSON.parse(new TextDecoder().decode(await makeBundle(payload)));
    const bytes = Buffer.from(file[field], "base64");
    bytes[bytes.length - 1] ^= 1;
    file[field] = bytes.toString("base64");
    const release = new PassphraseKeyRelease(() => "correct horse");
    await expect(decryptBundle(encode(file), () => release)).rejects.toThrow("wrong key or modified bundle");
  });

  it("rejects scrypt parameters outside the allowed range", async () => {
    const file = JSON.parse(new TextDecoder().decode(await makeBundle(payload)));
    const release = new PassphraseKeyRelease(() => "correct horse");
    for (const keyRelease of [
      {...file.keyRelease, logN: 30},
      {...file.keyRelease, logN: 1},
      {...file.keyRelease, r: 1024},
      {...file.keyRelease, salt: "AAAA"},
    ]) {
      await expect(decryptBundle(encode({...file, keyRelease}), () => release)).rejects.toThrow("Bundle passphrase");
    }
  });

  it("rejects malformed bundle files", () => {
    expect(() => parseBundleFile(encode("x"))).toThrow("must be a JSON object");
    expect(() => parseBundleFile(new Uint8Array([0x7b]))).toThrow("not valid JSON");
    expect(() => parseBundleFile(encode({version: 2}))).toThrow("Unsupported bundle version");
    expect(() => parseBundleFile(encode({version: 1, keyRelease: {}}))).toThrow("keyRelease");
    expect(() =>
      parseBundleFile(
        encode({version: 1, keyRelease: {type: "x"}, encryptedDataKey: "!!!!", nonce: "", ciphertext: ""})
      )
    ).toThrow("encryptedDataKey must be base64");
  });

  it("refuses to create a bundle from an invalid payload", async () => {
    const release = new PassphraseKeyRelease(() => "p");
    const bad = {...payload, store: {type: "floppy"}} as unknown as BundlePayload;
    await expect(createBundle(bad, release, PassphraseKeyRelease.newHeader(LOG_N))).rejects.toThrow("store.type");
  });

  describe("loadBundles", () => {
    const release = new PassphraseKeyRelease(() => "correct horse");
    function load(files: Record<string, Uint8Array>, tee = "none") {
      return loadBundles({
        uris: Object.keys(files),
        tee,
        secretSource: () => ({fetch: async (uri) => files[uri]}),
        keyRelease: () => release,
      });
    }

    it("merges keys across bundles and takes other fields from wherever they appear", async () => {
      const config = await load({
        a: await makeBundle(payload),
        b: await makeBundle({keys: [{scheme: "bls12381", secretKey: `0x${"02".repeat(32)}`}]}),
        c: await makeBundle({api: {auth: {signing: ["ab".repeat(32)]}}}),
      });
      expect(config.keys).toHaveLength(2);
      expect(config.network).toEqual(payload.network);
      expect(config.api).toEqual({auth: {signing: ["ab".repeat(32)]}});
    });

    it("rejects bundles that disagree", async () => {
      await expect(
        load({a: await makeBundle(payload), b: await makeBundle({store: {type: "file", dir: "/x"}})})
      ).rejects.toThrow("Bundles disagree on the store field");
    });

    it("loads TLS and each authorization role from independent encrypted objects", async () => {
      const tls = {cert: "-----BEGIN CERTIFICATE-----\ntest", key: "-----BEGIN PRIVATE KEY-----\ntest"};
      const config = await load({
        keys: await makeBundle({keys: payload.keys}),
        safety: await makeBundle({network: payload.network, store: payload.store}),
        tls: await makeBundle({api: {tls}}),
        signing: await makeBundle({api: {auth: {signing: ["ab".repeat(32)]}}}),
        admin: await makeBundle({api: {auth: {admin: ["cd".repeat(32)]}}}),
      });
      expect(config.api).toEqual({tls, auth: {signing: ["ab".repeat(32)], admin: ["cd".repeat(32)]}});
    });

    it("rejects conflicting authorization objects instead of expanding access", async () => {
      await expect(
        load({
          keys: await makeBundle(payload),
          first: await makeBundle({api: {auth: {admin: ["ab".repeat(32)]}}}),
          second: await makeBundle({api: {auth: {admin: ["cd".repeat(32)]}}}),
        })
      ).rejects.toThrow("Bundles disagree on the api.auth.admin field");
    });

    it("rejects a set of bundles with a required field missing", async () => {
      await expect(load({a: await makeBundle({keys: payload.keys})})).rejects.toThrow("No bundle has a network field");
      await expect(load({a: await makeBundle({network: payload.network, store: payload.store})})).rejects.toThrow(
        "No bundle has keys"
      );
    });

    it("names the failing bundle", async () => {
      await expect(load({"file:///tmp/bad.json": encode({version: 9})})).rejects.toThrow(
        "Bundle file:///tmp/bad.json: Unsupported bundle version"
      );
    });

    it("refuses a key release that the platform does not allow", async () => {
      const files = {a: await makeBundle(payload)};
      await expect(
        loadBundles({uris: ["a"], tee: "nitro", secretSource: () => ({fetch: async () => files.a})})
      ).rejects.toThrow("not available with --tee nitro");
    });
  });
});
