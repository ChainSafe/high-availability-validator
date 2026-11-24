import {EncryptCommand, EncryptCommandOutput, KMSClient} from "@aws-sdk/client-kms";
import {
  AWS_KMS_ENCRYPTION_ALGORITHM,
  AWS_KMS_ENCRYPTION_CONTEXT,
  AWS_KMS_TYPE,
  MAX_CIPHERTEXT_BLOB_BYTES,
  assertAwsKmsHeader,
  describeKmsError,
} from "./awsKms.js";
import {DATA_KEY_BYTES} from "./envelope.js";
import type {KeyRelease} from "./keyRelease.js";
import {KeyReleaseHeader} from "./types.js";

// Tooling for `bundle create`, on the operator's machine. The signer never loads a client
// from here: it only ever decrypts, through the platform, with credentials handed to it
// (`awsKms.ts`).

/** The one KMS call wrapping needs. A test passes its own. */
export type KmsEncryptClient = Pick<KMSClient, "send">;

/**
 * Wraps a new bundle's data key with KMS `Encrypt`.
 *
 * Runs where the operator is signed in to AWS, so the client finds credentials the way the
 * AWS command line does: environment variables, the shared configuration and credentials
 * files, single sign-on. The caller needs `kms:Encrypt` on the key. That permission decides
 * who can make a bundle a signer will open, so the signer's own role must never have it.
 */
export class AwsKmsWrap implements Pick<KeyRelease, "type" | "wrap"> {
  readonly type = AWS_KMS_TYPE;

  /** `client`: for tests. Default: one made for the header's region, with the machine's AWS credentials. */
  constructor(private readonly client?: KmsEncryptClient) {}

  async wrap(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array> {
    const {keyId, region} = assertAwsKmsHeader(header);
    if (dataKey.length !== DATA_KEY_BYTES) throw new Error("Bundle data key has the wrong length");
    const ownClient = this.client === undefined ? new KMSClient({region}) : undefined;
    let response: EncryptCommandOutput;
    try {
      response = await (this.client ?? (ownClient as KMSClient)).send(
        new EncryptCommand({
          KeyId: keyId,
          Plaintext: dataKey,
          // Refused by KMS for any key that is not a symmetric encryption key
          EncryptionAlgorithm: AWS_KMS_ENCRYPTION_ALGORITHM,
          EncryptionContext: {...AWS_KMS_ENCRYPTION_CONTEXT},
        })
      );
    } catch (e) {
      throw describeKmsError("Encrypt", e);
    } finally {
      ownClient?.destroy();
    }
    if (response.KeyId !== keyId) throw new Error("AWS KMS encrypted with a different key than the one named");
    const wrapped = response.CiphertextBlob;
    if (wrapped === undefined || wrapped.length === 0 || wrapped.length > MAX_CIPHERTEXT_BLOB_BYTES) {
      throw new Error("AWS KMS returned no usable ciphertext for the bundle data key");
    }
    return wrapped;
  }
}
