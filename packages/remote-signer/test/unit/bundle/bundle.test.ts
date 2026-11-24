import {describe, expect, it, vi} from "vitest";
import {encryptBundle} from "../../../src/bundle/envelope.js";
import {
  BundlePayload,
  KeyRelease,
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
        hostTrusted: tee === "none",
        secretSource: () => ({fetch: async (uri) => files[uri]}),
        keyRelease: () => release,
      });
    }

    it("hands the platform and the launch credentials to the source and the release", async () => {
      const context = {credentials: {accessKeyId: "a", secretAccessKey: "b", sessionToken: "c"}};
      const seen: unknown[] = [];
      const bundle = await makeBundle(payload);
      await loadBundles({
        uris: ["a"],
        tee: "none",
        hostTrusted: true,
        context,
        secretSource: (_uri, given) => {
          seen.push(given);
          return {fetch: async () => bundle};
        },
        keyRelease: (_type, _tee, given) => {
          seen.push(given);
          return release;
        },
      });
      expect(seen).toEqual([context, context]);
    });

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

    it("loads several bundles only when each proves who made it", async () => {
      // Anyone can wrap for this release, as with a public key: its bundles prove nothing about their maker
      const dataKey = new Uint8Array(32).fill(7);
      const unwrap = vi.fn(async () => Uint8Array.from(dataKey));
      const open: KeyRelease = {type: "open", evidenceFormats: [], authenticatesMaker: false, unwrap};
      // A bundle under the data key that `unwrap` gives back
      const openBundle = (p: BundlePayload): Uint8Array =>
        encode(encryptBundle({type: "open"}, new Uint8Array(8), dataKey, encode(p)));
      const keys = openBundle(payload);
      const api = openBundle({api: {auth: {signing: ["ab".repeat(32)]}}});
      const select = (type: string): KeyRelease => (type === "open" ? open : release);
      const run = (files: Record<string, Uint8Array>) =>
        loadBundles({
          uris: Object.keys(files),
          tee: "nitro",
          hostTrusted: false,
          secretSource: () => ({fetch: async (uri) => files[uri]}),
          keyRelease: select,
        });

      // One such bundle: fine
      expect((await run({keys})).keys).toEqual(payload.keys);
      expect(unwrap).toHaveBeenCalledTimes(1);
      // Two: refused, and no key is asked for
      unwrap.mockClear();
      await expect(run({keys, api})).rejects.toThrow(
        "Bundle keys: key release open allows one bundle per start, and 2 were given"
      );
      // One of them next to a passphrase bundle: still refused, whichever comes first
      const passphraseBundle = await makeBundle({api: {auth: {signing: ["cd".repeat(32)]}}});
      await expect(run({passphraseBundle, keys})).rejects.toThrow("Bundle keys: key release open allows one bundle");
      await expect(run({keys, passphraseBundle})).rejects.toThrow("Put everything in one bundle");
      expect(unwrap).not.toHaveBeenCalled();
    });

    it("refuses a passphrase where the host is not trusted", async () => {
      const files = {a: await makeBundle(payload)};
      await expect(
        loadBundles({
          uris: ["a"],
          tee: "nitro",
          hostTrusted: false,
          secretSource: () => ({fetch: async () => files.a}),
        })
      ).rejects.toThrow("not available with --tee nitro");
    });
  });
});
