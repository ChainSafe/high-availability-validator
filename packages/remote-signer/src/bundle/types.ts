// Bundle file and payload shapes (04).

export const BUNDLE_VERSION = 1;
/** AAD of every AES-256-GCM operation on a bundle */
export const BUNDLE_AAD = new TextEncoder().encode(`{"version":${BUNDLE_VERSION}}`);

/** Untrusted bundle header field. Each `KeyRelease` validates the fields it uses. */
export interface KeyReleaseHeader {
  type: string;
  [field: string]: unknown;
}

/** The bundle file, JSON. Binary fields are base64. */
export interface BundleFile {
  version: number;
  keyRelease: KeyReleaseHeader;
  encryptedDataKey: string;
  nonce: string;
  ciphertext: string;
}

export interface NetworkPayload {
  /** 0x-hex, 32 bytes */
  genesisValidatorsRoot: string;
  /** Unix seconds */
  genesisTime: number;
  /** Lodestar network name, or an inline chain config in the spec's JSON form */
  chainConfig: string | Record<string, unknown>;
}

export type StorePayload = {type: "memory"} | {type: "file"; dir: string};

export interface TlsPayload {
  /** PEM, leaf first, then intermediates */
  cert: string;
  /** PEM, PKCS#8, unencrypted */
  key: string;
}

/** SHA-256 hex of each accepted bearer token, per role (06) */
export interface AuthPayload {
  signing?: string[];
  admin?: string[];
}

export interface ApiPayload {
  tls?: TlsPayload;
  auth?: AuthPayload;
}

export type KeyPayload =
  | {scheme: "bls12381"; secretKey: string}
  | {scheme: "bls12381"; keystore: Record<string, unknown>; password: string};

/** Plaintext of one bundle. Every field is optional in a single bundle. */
export interface BundlePayload {
  network?: NetworkPayload;
  store?: StorePayload;
  api?: ApiPayload;
  keys?: KeyPayload[];
  interchange?: unknown;
}

/** All bundles merged, or plaintext mode's flags and files: what boot runs on */
export interface SignerConfig {
  network: NetworkPayload;
  store: StorePayload;
  api: ApiPayload;
  keys: KeyPayload[];
}
