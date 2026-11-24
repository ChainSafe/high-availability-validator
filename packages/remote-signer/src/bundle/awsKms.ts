import {KeyObject, generateKeyPair} from "node:crypto";
import {DecryptCommand, DecryptCommandInput, DecryptCommandOutput, KMSClient} from "@aws-sdk/client-kms";
import {NodeHttpHandler} from "@smithy/node-http-handler";
import {TeePlatform} from "../platform/interface.js";
import {NITRO_EVIDENCE_FORMAT} from "../platform/nitro.js";
import {createHttpsAgent} from "../platform/transport.js";
import {describeEnvelopeStructure, openRecipientEnvelope} from "./cms.js";
import {DATA_KEY_BYTES} from "./envelope.js";
import type {KeyRelease} from "./keyRelease.js";
import {KeyReleaseHeader} from "./types.js";

// Key release through AWS KMS (04 "Key release"). The bundle's data key is encrypted to the
// public key of an RSA key pair whose private half never leaves KMS; opening a bundle is one
// `Decrypt` call. Two releases share this file:
//
//   aws-kms-nitro  inside a Nitro enclave. The call carries the enclave's attestation document
//                  and KMS answers with the data key encrypted to a key only this enclave holds.
//                  The KMS key policy decides which enclave image may ask.
//   aws-kms        on a host the operator trusts. A plain call: whoever has the credentials
//                  has the data key. No TEE guarantee.
//
// Both reach KMS through the platform and sign with credentials given to them. Nothing here
// looks for credentials by itself: inside an enclave there is nowhere to look, and a library
// that tried would open its own connections past the platform.
//
// Bundles are made on a machine with no network, from the public key alone (`awsKmsOffline.ts`).
// A public key is public: KMS will unwrap a data key for anyone's bundle. Neither release
// therefore says who made a bundle, and `loadBundles` loads only one such bundle per start
// (04 "One bundle").

export const AWS_KMS_TYPE = "aws-kms";

/** `keyRelease` of a bundle whose data key is wrapped to the public key of an AWS KMS key */
export interface AwsKmsHeader extends KeyReleaseHeader {
  type: "aws-kms";
  /** Key ARN of an RSA-4096 KMS key for encryption and decryption. Not an alias, not a bare key ID. */
  keyArn: string;
  /** How the data key was encrypted to the public key. One value is accepted. */
  encryptionAlgorithm: "RSAES_OAEP_SHA_256";
}

/**
 * RSA with OAEP padding, SHA-256 as the hash and inside the mask generation function, empty
 * label: the name KMS gives it. Also the only algorithm KMS offers for encrypting its answer
 * to an attested caller.
 */
export const AWS_KMS_ENCRYPTION_ALGORITHM = "RSAES_OAEP_SHA_256";
/** The KMS key spec bundles are wrapped for: `RSA_4096` */
export const AWS_KMS_KEY_BITS = 4096;
/** An RSA ciphertext is as long as the modulus */
export const WRAPPED_DATA_KEY_BYTES = AWS_KMS_KEY_BITS / 8;
/** What AWS's own enclave client generates for the key KMS encrypts its answer to */
const RECIPIENT_RSA_BITS = 2048;
/** Limit of the KMS API: `Recipient.AttestationDocument` */
const MAX_ATTESTATION_DOCUMENT_BYTES = 262144;

/** A key ARN names region, account and key. An ARN is far shorter than this. */
const MAX_KEY_ARN_LENGTH = 256;
/**
 * `arn:aws:kms:<region>:<account>:key/<key id>`. The key ID is a UUID, or `mrk-` and 32 hex
 * digits for a multi-Region key. Only the `aws` partition: the endpoint name below is its.
 */
const KEY_ARN =
  /^arn:aws:kms:([a-z]{2}(?:-[a-z]{1,16}){1,3}-[0-9]{1,2}):[0-9]{12}:key\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const HEADER_FIELDS = ["type", "keyArn", "encryptionAlgorithm"];

/** Boot must not wait forever on a forwarder that accepts a connection and then goes quiet */
const CONNECTION_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;

/**
 * Whether KMS accepts an attestation document on `Decrypt` with an asymmetric key, and applies
 * the `kms:RecipientAttestation` policy conditions to it, is not stated in AWS's documentation
 * (05a O15). Added to the errors a first run on hardware would show if it does not, so that the
 * case is recognised for what it is.
 */
export const ASYMMETRIC_ATTESTATION_HINT =
  "If the key policy and the measurements are right, KMS may not support attestation with an asymmetric key: " +
  "not verified, see 05a O15";
/** Errors KMS documents for `Decrypt` that have nothing to do with that question */
const UNRELATED_TO_ATTESTATION = new Set([
  "IncorrectKeyException",
  "NotFoundException",
  "DisabledException",
  "KMSInvalidStateException",
  "InvalidCiphertextException",
  "KeyUnavailableException",
  "KMSInternalException",
  "DependencyTimeoutException",
  "ExpiredTokenException",
  "UnrecognizedClientException",
  "IncompleteSignature",
  "ThrottlingException",
]);

/** Header of a new bundle */
export function newAwsKmsHeader(keyArn: string): AwsKmsHeader {
  return assertAwsKmsHeader({type: AWS_KMS_TYPE, keyArn, encryptionAlgorithm: AWS_KMS_ENCRYPTION_ALGORITHM});
}

/** The region inside a key ARN that `assertAwsKmsHeader` accepted: where the signer calls KMS */
export function awsKmsRegion(header: AwsKmsHeader): string {
  return (KEY_ARN.exec(header.keyArn) as RegExpExecArray)[1];
}

/**
 * The header comes from the bundle file, which anyone can edit. It decides which host the
 * signer connects to and which key it asks for, so it is checked field by field and anything
 * unexpected is refused. A header changed to another valid key still gets nothing: only the
 * key whose public half wrapped the data key can unwrap it.
 */
export function assertAwsKmsHeader(header: KeyReleaseHeader): AwsKmsHeader {
  if (header.type !== AWS_KMS_TYPE) throw new Error(`Bundle keyRelease type is not ${AWS_KMS_TYPE}: ${header.type}`);
  const unknown = Object.keys(header).filter((field) => !HEADER_FIELDS.includes(field));
  if (unknown.length > 0) {
    throw new Error(`Bundle ${AWS_KMS_TYPE} keyRelease has unknown fields: ${unknown.map(printable).join(", ")}`);
  }
  const {keyArn, encryptionAlgorithm} = header;
  if (typeof keyArn !== "string" || keyArn.length > MAX_KEY_ARN_LENGTH || !KEY_ARN.test(keyArn)) {
    throw new Error(
      `Bundle ${AWS_KMS_TYPE} keyRelease.keyArn must be a key ARN: arn:aws:kms:<region>:<account>:key/<key id>`
    );
  }
  if (encryptionAlgorithm !== AWS_KMS_ENCRYPTION_ALGORITHM) {
    throw new Error(`Bundle ${AWS_KMS_TYPE} keyRelease.encryptionAlgorithm must be ${AWS_KMS_ENCRYPTION_ALGORITHM}`);
  }
  return {type: AWS_KMS_TYPE, keyArn, encryptionAlgorithm};
}

/** Credentials for signing KMS requests. Always handed in; never looked up. */
export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  /** Present for temporary credentials, such as an instance role's */
  sessionToken?: string;
}

export interface AwsKmsOptions {
  /** Carries every connection to KMS */
  platform: TeePlatform;
  credentials: AwsCredentials;
  /** PEM root certificates the KMS endpoint must chain to. Default: the roots built into Node.js. */
  ca?: string | string[];
}

/**
 * Names of the environment variables a trusted host's credentials are read from: the ones
 * the AWS tools use. Read by this code, not by the AWS library, so that nothing else is tried.
 */
export const AWS_CREDENTIAL_ENV = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"] as const;

/** Credentials for `--tee none`, or undefined when the two required variables are not both set */
export function awsCredentialsFromEnv(env: NodeJS.ProcessEnv = process.env): AwsCredentials | undefined {
  const [accessKeyId, secretAccessKey, sessionToken] = AWS_CREDENTIAL_ENV.map((name) => env[name]);
  if (accessKeyId === undefined || accessKeyId === "" || secretAccessKey === undefined || secretAccessKey === "") {
    return undefined;
  }
  return {accessKeyId, secretAccessKey, sessionToken: sessionToken === "" ? undefined : sessionToken};
}

/**
 * A KMS client that can only do what the signer intends: the endpoint is spelled out from the
 * validated region, so no environment variable or configuration file can point it elsewhere;
 * the credentials are the given ones; every connection is opened by the platform and its TLS
 * session ends in this process.
 */
function createKmsClient(opts: AwsKmsOptions, region: string): KMSClient {
  const {accessKeyId, secretAccessKey, sessionToken} = opts.credentials;
  return new KMSClient({
    region,
    endpoint: `https://kms.${region}.amazonaws.com`,
    credentials: {accessKeyId, secretAccessKey, sessionToken},
    requestHandler: new NodeHttpHandler({
      httpsAgent: createHttpsAgent(opts.platform, {ca: opts.ca}),
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
    }),
    // Every setting the library would otherwise look up in the environment or in the AWS
    // configuration files of a home directory. Given here, nothing is looked up.
    maxAttempts: MAX_ATTEMPTS,
    retryMode: "standard",
    defaultsMode: "standard",
    authSchemePreference: ["sigv4"],
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    userAgentAppId: async () => undefined,
    // Looked up later than the others, when the first request is signed, and then in the
    // AWS configuration files too
    disableClockSkewCorrection: false,
  });
}

/**
 * `aws-kms-nitro` (04): the data key is released only to an attested enclave.
 *
 * 1. Make an RSA key pair that exists for this one call.
 * 2. Ask the platform for an attestation document that contains the public key. The Nitro
 *    hypervisor signs it together with the measurements of the running image.
 * 3. Call KMS `Decrypt` with that document. KMS verifies the signature, compares the
 *    measurements with the key policy, and if they match decrypts the data key with its
 *    private key and encrypts it again to the public key from the document.
 * 4. Decrypt the answer with the private key.
 *
 * The parent instance forwards the request and sees the response, but the response is useless
 * without the private key, which never leaves this process. The credentials only say which
 * IAM role is asking; they are known to the parent and release nothing without the attestation.
 */
export class AwsKmsNitroKeyRelease implements KeyRelease {
  readonly type = "aws-kms-nitro";
  readonly evidenceFormats: string[] = [NITRO_EVIDENCE_FORMAT];
  /** Anyone with the KMS key's public key can wrap a data key that KMS then releases here */
  readonly authenticatesMaker = false;

  constructor(private readonly opts: AwsKmsOptions) {}

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const kmsHeader = assertAwsKmsHeader(header);
    assertWrappedDataKey(encryptedDataKey);

    const {publicKey, privateKey} = await generateRecipientKeyPair();
    // The form AWS's enclave client puts in the document: DER SubjectPublicKeyInfo
    const publicKeyDer = publicKey.export({type: "spki", format: "der"});
    const evidence = await this.opts.platform.attest({publicKey: publicKeyDer});
    // KMS accepts a Nitro document and nothing else. Stop before sending anything if this
    // platform is not one whose attestation KMS can check.
    if (!this.evidenceFormats.includes(evidence.format)) {
      throw new Error(
        `Bundle key release ${this.type} needs ${NITRO_EVIDENCE_FORMAT} attestation, this platform gives ${printable(evidence.format)}`
      );
    }
    if (evidence.data.length === 0 || evidence.data.length > MAX_ATTESTATION_DOCUMENT_BYTES) {
      throw new Error(`Attestation document of ${evidence.data.length} bytes cannot be sent to AWS KMS`);
    }

    let response: DecryptCommandOutput;
    try {
      response = await decrypt(
        this.opts,
        kmsHeader,
        {AttestationDocument: evidence.data, KeyEncryptionAlgorithm: AWS_KMS_ENCRYPTION_ALGORITHM},
        encryptedDataKey
      );
    } catch (e) {
      const cause = (e as Error).cause;
      const refusedByKms = cause instanceof Error && "$fault" in cause && !UNRELATED_TO_ATTESTATION.has(cause.name);
      if (!refusedByKms) throw e;
      throw new Error(`${(e as Error).message}. ${ASYMMETRIC_ATTESTATION_HINT}`, {cause});
    }

    // With an attestation document KMS leaves `Plaintext` empty and encrypts its answer to the
    // enclave. A plaintext data key means the answer was not bound to this enclave: either the
    // key policy released it to the credentials alone, which the parent instance also holds,
    // or KMS took no notice of the document. Either way the bundle is not protected by the
    // image's measurements. Refuse it. "Null or empty", says the API reference: both are absent.
    if ((response.Plaintext?.length ?? 0) > 0) {
      response.Plaintext?.fill(0);
      throw new Error(
        "AWS KMS returned the data key in plaintext to an attested request. Refusing it: the key policy lets " +
          `these credentials decrypt without attestation, so the bundle is not protected. ${ASYMMETRIC_ATTESTATION_HINT}`
      );
    }
    const envelope = response.CiphertextForRecipient;
    if (envelope === undefined || envelope === null || envelope.length === 0) {
      throw new Error(
        `AWS KMS returned no CiphertextForRecipient: it did not act on the attestation document. ${ASYMMETRIC_ATTESTATION_HINT}`
      );
    }
    assertSameKey(response, kmsHeader.keyArn);

    let dataKey: Uint8Array;
    try {
      dataKey = openRecipientEnvelope(envelope, privateKey);
    } catch (e) {
      // The outline holds no key material. It is what is needed to see how KMS's answer
      // differs from the structure this code was written against (05a O2).
      throw new Error(`${(e as Error).message}. Structure: ${describeEnvelopeStructure(envelope)}`);
    }
    if (dataKey.length !== DATA_KEY_BYTES) {
      dataKey.fill(0);
      throw new Error("AWS KMS released a bundle data key of the wrong length");
    }
    // The key pair is dropped here. Node.js has no call that wipes a key object: OpenSSL frees
    // the private key when the object is collected. It was never exported or written anywhere.
    return dataKey;
  }
}

/**
 * `aws-kms` on a trusted host (04): `Decrypt` authorised by IAM alone. The data key comes back
 * in the response, protected only by TLS. Never selected where the host is not trusted.
 */
export class AwsKmsKeyRelease implements KeyRelease {
  readonly type = AWS_KMS_TYPE;
  readonly evidenceFormats: string[] = [];
  /** Anyone with the KMS key's public key can wrap a data key that KMS then releases here */
  readonly authenticatesMaker = false;

  constructor(private readonly opts: AwsKmsOptions) {}

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const kmsHeader = assertAwsKmsHeader(header);
    assertWrappedDataKey(encryptedDataKey);
    const response = await decrypt(this.opts, kmsHeader, undefined, encryptedDataKey);
    const dataKey = response.Plaintext;
    try {
      assertSameKey(response, kmsHeader.keyArn);
      if (dataKey === undefined || dataKey === null || dataKey.length !== DATA_KEY_BYTES) {
        throw new Error("AWS KMS returned a bundle data key of the wrong length");
      }
      return dataKey;
    } catch (e) {
      dataKey?.fill(0);
      throw e;
    }
  }
}

/**
 * One `Decrypt` call on a client that is closed afterwards: KMS is used at boot only. The key
 * and the algorithm are always named: for an asymmetric key KMS requires both, and it then
 * uses that key and no other. No encryption context: KMS has none for asymmetric keys.
 */
async function decrypt(
  opts: AwsKmsOptions,
  header: AwsKmsHeader,
  recipient: DecryptCommandInput["Recipient"],
  encryptedDataKey: Uint8Array
): Promise<DecryptCommandOutput> {
  const client = createKmsClient(opts, awsKmsRegion(header));
  try {
    return await client.send(
      new DecryptCommand({
        KeyId: header.keyArn,
        CiphertextBlob: encryptedDataKey,
        EncryptionAlgorithm: header.encryptionAlgorithm,
        ...(recipient === undefined ? {} : {Recipient: recipient}),
      })
    );
  } catch (e) {
    throw describeKmsError("Decrypt", e);
  } finally {
    // Closes the kept-alive connection
    client.destroy();
  }
}

/**
 * One line for the operator: which call failed, KMS's error name and its message. KMS's
 * messages name the key and the caller, never key material.
 */
export function describeKmsError(operation: string, error: unknown): Error {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`AWS KMS ${operation} failed: ${printable(name)}: ${printable(message)}`, {cause: error});
}

/** RSA-4096 gives a ciphertext of exactly 512 bytes: anything else was not wrapped for this key spec */
function assertWrappedDataKey(encryptedDataKey: Uint8Array): void {
  if (encryptedDataKey.length !== WRAPPED_DATA_KEY_BYTES) {
    throw new Error(`Bundle encryptedDataKey must be ${WRAPPED_DATA_KEY_BYTES} bytes for ${AWS_KMS_TYPE}`);
  }
}

/** KMS reports the key it used. It must be the one the bundle names. */
function assertSameKey(response: DecryptCommandOutput, keyArn: string): void {
  if (response.KeyId !== keyArn) throw new Error("AWS KMS answered for a different key than the bundle names");
}

function generateRecipientKeyPair(): Promise<{publicKey: KeyObject; privateKey: KeyObject}> {
  return new Promise((resolve, reject) => {
    generateKeyPair(
      "rsa",
      {modulusLength: RECIPIENT_RSA_BITS, publicExponent: 0x10001},
      (error, publicKey, privateKey) => (error ? reject(error) : resolve({publicKey, privateKey}))
    );
  });
}

/** Text from outside (KMS, the forwarder, a bundle header) on its way into a log line */
function printable(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, " ").slice(0, 400);
}
