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

/** Static AWS access key of the signer's own store account. Never the instance role's (04). */
export interface AwsCredentialsPayload {
  accessKeyId: string;
  secretAccessKey: string;
  /** Present for temporary credentials. They stop working when they expire: the bundle must be replaced first. */
  sessionToken?: string;
}

/** The DynamoDB store (03): where the tables are and the access key the signer reads and writes them with */
export interface DynamoDbStorePayload {
  type: "dynamodb";
  /** AWS Region of the tables. Requests are signed for this Region. */
  region: string;
  /** Table of the slashing records */
  slashingTable: string;
  /** Table of the signing history. Always another table than `slashingTable`: the two are never kept together. */
  historyTable: string;
  /**
   * `https://host[:port]`, for a VPC endpoint or DynamoDB Local. Default: the Region's public
   * endpoint. `http://` is refused in a TEE (06).
   */
  endpoint?: string;
  /** PEM root certificates the endpoint's certificate must chain to. Default: the roots built into Node.js. */
  ca?: string;
  credentials: AwsCredentialsPayload;
}

export type StorePayload = {type: "memory"} | {type: "file"; dir: string} | DynamoDbStorePayload;

/** One operator's authenticated time service: NTS, RFC 8915 (08) */
export interface TimeSourcePayload {
  /** Who runs it. Servers of one organisation are one operator: they fail and lie together. */
  operator: string;
  /** NTS key exchange server. Its certificate must carry this name. */
  host: string;
  /** Default 4460 */
  port?: number;
  /**
   * NTP servers the key exchange may hand the signer to: `host:port`, or `*:port` for any
   * server the operator names on that port. Default: `host` on port 123.
   */
  ntpServers?: string[];
  /** PEM. Default: the public root certificates. For an operator's own time servers. */
  ca?: string;
}

/** Present: the signer takes time from these and not from its host (08) */
export interface ClockPayload {
  sources: TimeSourcePayload[];
}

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

export interface XmssRangePayload {
  first: number;
  last: number;
}

export interface LeanXmssKeyPayload {
  scheme: "leanxmss";
  keystore: Record<string, unknown>;
  password: string;
  xmssLeaves: XmssRangePayload;
  vrfSlots: XmssRangePayload;
  account?: number;
  xmssCacheUrl?: string;
  vrfStateUrl?: string;
}

export type KeyPayload =
  | {scheme: "bls12381"; secretKey: string}
  | {scheme: "bls12381"; keystore: Record<string, unknown>; password: string}
  | LeanXmssKeyPayload;

export interface PqPayload {
  initLeafRecords?: boolean;
}

/** Plaintext of one bundle. Every field is optional in a single bundle. */
export interface BundlePayload {
  network?: NetworkPayload;
  store?: StorePayload;
  api?: ApiPayload;
  clock?: ClockPayload;
  pq?: PqPayload;
  keys?: KeyPayload[];
  interchange?: unknown;
}

/** All bundles merged, or plaintext mode's flags and files: what boot runs on */
export interface SignerConfig {
  network: NetworkPayload;
  store: StorePayload;
  api: ApiPayload;
  /** Absent: the platform's default (08 "Clock per platform") */
  clock?: ClockPayload;
  pq?: PqPayload;
  keys: KeyPayload[];
}
