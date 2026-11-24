import {KeyObject, generateKeyPair} from "node:crypto";
import {DecryptCommand, DecryptCommandInput, DecryptCommandOutput, KMSClient} from "@aws-sdk/client-kms";
import {NodeHttpHandler} from "@smithy/node-http-handler";
import {TeePlatform} from "../platform/interface.js";
import {NITRO_EVIDENCE_FORMAT} from "../platform/nitro.js";
import {createHttpsAgent} from "../platform/transport.js";
import {describeEnvelopeStructure, openRecipientEnvelope} from "./cms.js";
import {DATA_KEY_BYTES} from "./envelope.js";
import type {KeyRelease} from "./keyRelease.js";
import {BUNDLE_VERSION, KeyReleaseHeader} from "./types.js";

// Key release through AWS KMS (04 "Key release"). The bundle's data key is encrypted by a
// symmetric KMS key; opening a bundle is one `Decrypt` call. Two releases share this file:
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

export const AWS_KMS_TYPE = "aws-kms";

/** `keyRelease` of a bundle whose data key is wrapped by AWS KMS */
export interface AwsKmsHeader extends KeyReleaseHeader {
  type: "aws-kms";
  /** Key ARN of a symmetric encryption KMS key. Not an alias and not a bare key ID. */
  keyId: string;
  /** Region of the key: the KMS endpoint the signer calls. Must be the region in `keyId`. */
  region: string;
}

/**
 * Sent with every `Encrypt` and `Decrypt` of a bundle data key. KMS binds it to the
 * ciphertext: a decrypt with any other context fails. It keeps the wrapped data key apart from
 * everything else the same KMS key may encrypt, and gives the key policy something to match
 * (`kms:EncryptionContext:remote-signer-bundle`). It is not secret and appears in CloudTrail.
 */
export const AWS_KMS_ENCRYPTION_CONTEXT: Readonly<Record<string, string>> = Object.freeze({
  "remote-signer-bundle": String(BUNDLE_VERSION),
});

/** The algorithm of a symmetric encryption KMS key. Sent explicitly so no other key type is accepted. */
export const AWS_KMS_ENCRYPTION_ALGORITHM = "SYMMETRIC_DEFAULT";
/** The only algorithm KMS offers for encrypting its answer to an attested caller */
const RECIPIENT_KEY_ENCRYPTION_ALGORITHM = "RSAES_OAEP_SHA_256";
/** What AWS's own enclave client generates for the same purpose */
const RECIPIENT_RSA_BITS = 2048;
/** Limits of the KMS API: `CiphertextBlob` and `Recipient.AttestationDocument` */
export const MAX_CIPHERTEXT_BLOB_BYTES = 6144;
const MAX_ATTESTATION_DOCUMENT_BYTES = 262144;

/** A key ARN names region, account and key. An ARN is far shorter than this. */
const MAX_KEY_ARN_LENGTH = 256;
/**
 * `arn:aws:kms:<region>:<account>:key/<key id>`. The key ID is a UUID, or `mrk-` and 32 hex
 * digits for a multi-Region key. Only the `aws` partition: the endpoint name below is its.
 */
const KEY_ARN =
  /^arn:aws:kms:([a-z]{2}(?:-[a-z]{1,16}){1,3}-[0-9]{1,2}):[0-9]{12}:key\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const HEADER_FIELDS = ["type", "keyId", "region"];

/** Boot must not wait forever on a forwarder that accepts a connection and then goes quiet */
const CONNECTION_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;

/** Header of a new bundle. `region` defaults to the one in the key ARN. */
export function newAwsKmsHeader(keyId: string, region?: string): AwsKmsHeader {
  const arnRegion = KEY_ARN.exec(keyId)?.[1];
  return assertAwsKmsHeader({type: AWS_KMS_TYPE, keyId, region: region ?? arnRegion ?? ""});
}

/**
 * The header comes from the bundle file, which anyone can edit. It decides which host the
 * signer connects to and which key it asks for, so it is checked field by field and anything
 * unexpected is refused. A header changed to another valid key or region still gets nothing:
 * KMS refuses to decrypt with a key that did not encrypt the data key.
 */
export function assertAwsKmsHeader(header: KeyReleaseHeader): AwsKmsHeader {
  if (header.type !== AWS_KMS_TYPE) throw new Error(`Bundle keyRelease type is not ${AWS_KMS_TYPE}: ${header.type}`);
  const unknown = Object.keys(header).filter((field) => !HEADER_FIELDS.includes(field));
  if (unknown.length > 0) {
    throw new Error(`Bundle ${AWS_KMS_TYPE} keyRelease has unknown fields: ${unknown.map(printable).join(", ")}`);
  }
  const {keyId, region} = header;
  const match = typeof keyId === "string" && keyId.length <= MAX_KEY_ARN_LENGTH ? KEY_ARN.exec(keyId) : null;
  if (typeof keyId !== "string" || match === null) {
    throw new Error(
      `Bundle ${AWS_KMS_TYPE} keyRelease.keyId must be a key ARN: arn:aws:kms:<region>:<account>:key/<key id>`
    );
  }
  if (region !== match[1]) {
    throw new Error(`Bundle ${AWS_KMS_TYPE} keyRelease.region must be the region of the key ARN, ${match[1]}`);
  }
  return {type: AWS_KMS_TYPE, keyId, region};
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
  });
}

/**
 * `aws-kms-nitro` (04): the data key is released only to an attested enclave.
 *
 * 1. Make an RSA key pair that exists for this one call.
 * 2. Ask the platform for an attestation document that contains the public key. The Nitro
 *    hypervisor signs it together with the measurements of the running image.
 * 3. Call KMS `Decrypt` with that document. KMS verifies the signature, compares the
 *    measurements with the key policy, and if they match encrypts the data key to the public
 *    key from the document.
 * 4. Decrypt the answer with the private key.
 *
 * The parent instance forwards the request and sees the response, but the response is useless
 * without the private key, which never leaves this process. The credentials only say which
 * IAM role is asking; they are known to the parent and release nothing without the attestation.
 */
export class AwsKmsNitroKeyRelease implements KeyRelease {
  readonly type = "aws-kms-nitro";
  readonly evidenceFormats: string[] = [NITRO_EVIDENCE_FORMAT];

  constructor(private readonly opts: AwsKmsOptions) {}

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const {keyId, region} = assertAwsKmsHeader(header);
    assertCiphertextBlob(encryptedDataKey);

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

    const response = await decrypt(this.opts, region, {
      KeyId: keyId,
      CiphertextBlob: encryptedDataKey,
      EncryptionAlgorithm: AWS_KMS_ENCRYPTION_ALGORITHM,
      EncryptionContext: {...AWS_KMS_ENCRYPTION_CONTEXT},
      Recipient: {AttestationDocument: evidence.data, KeyEncryptionAlgorithm: RECIPIENT_KEY_ENCRYPTION_ALGORITHM},
    });

    // With an attestation document KMS leaves `Plaintext` empty and encrypts its answer to the
    // enclave. A plaintext data key means the answer was not bound to this enclave: the key
    // policy released it to the credentials alone, and the parent instance holds the same
    // credentials. The bundle is then not protected by the image's measurements. Refuse it.
    // "Null or empty", says the API reference: both count as absent
    if ((response.Plaintext?.length ?? 0) > 0) {
      response.Plaintext?.fill(0);
      throw new Error(
        "AWS KMS returned the data key in plaintext to an attested request. Refusing it: " +
          "the key policy lets these credentials decrypt without attestation, so the bundle is not protected"
      );
    }
    const envelope = response.CiphertextForRecipient;
    if (envelope === undefined || envelope === null || envelope.length === 0) {
      throw new Error("AWS KMS returned no CiphertextForRecipient: it did not accept the attestation document");
    }
    assertSameKey(response, keyId);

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

  constructor(private readonly opts: AwsKmsOptions) {}

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const {keyId, region} = assertAwsKmsHeader(header);
    assertCiphertextBlob(encryptedDataKey);
    const response = await decrypt(this.opts, region, {
      KeyId: keyId,
      CiphertextBlob: encryptedDataKey,
      EncryptionAlgorithm: AWS_KMS_ENCRYPTION_ALGORITHM,
      EncryptionContext: {...AWS_KMS_ENCRYPTION_CONTEXT},
    });
    const dataKey = response.Plaintext;
    try {
      assertSameKey(response, keyId);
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

/** One `Decrypt` call on a client that is closed afterwards: KMS is used at boot only */
async function decrypt(opts: AwsKmsOptions, region: string, input: DecryptCommandInput): Promise<DecryptCommandOutput> {
  const client = createKmsClient(opts, region);
  try {
    return await client.send(new DecryptCommand(input));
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

function assertCiphertextBlob(encryptedDataKey: Uint8Array): void {
  if (encryptedDataKey.length === 0 || encryptedDataKey.length > MAX_CIPHERTEXT_BLOB_BYTES) {
    throw new Error(`Bundle encryptedDataKey must be 1 to ${MAX_CIPHERTEXT_BLOB_BYTES} bytes for AWS KMS`);
  }
}

/** KMS reports the key it used. It must be the one the bundle names. */
function assertSameKey(response: DecryptCommandOutput, keyId: string): void {
  if (response.KeyId !== keyId) throw new Error("AWS KMS answered for a different key than the bundle names");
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
