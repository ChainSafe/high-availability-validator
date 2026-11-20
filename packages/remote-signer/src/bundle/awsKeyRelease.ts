import {constants, createHash, createPublicKey, publicEncrypt} from "node:crypto";
import {DecryptCommand, KMSClient} from "@aws-sdk/client-kms";
import {DATA_KEY_BYTES} from "./envelope.js";
import {KeyRelease} from "./keyRelease.js";
import {KeyReleaseHeader} from "./types.js";

export interface AwsKmsHeader extends KeyReleaseHeader {
  type: "aws-kms";
  keyArn: string;
  encryptionAlgorithm: "RSAES_OAEP_SHA_256";
}

function validateHeader(header: KeyReleaseHeader): AwsKmsHeader {
  if (
    header.type !== "aws-kms" ||
    header.encryptionAlgorithm !== "RSAES_OAEP_SHA_256" ||
    typeof header.keyArn !== "string" ||
    !/^arn:aws:kms:[a-z]{2}(?:-[a-z]+)+-\d+:\d{12}:key\/[0-9a-f-]{36}$/.test(header.keyArn)
  ) {
    throw new Error("Invalid AWS KMS bundle key identifier or encryption algorithm");
  }
  return header as AwsKmsHeader;
}

/** Offline creation only. Pin the SPKI SHA-256 fingerprint through an independent trusted channel. */
export class OfflineAwsKmsKeyRelease implements KeyRelease {
  readonly type = "aws-kms";
  readonly evidenceFormats: string[] = [];
  private readonly publicKey;

  constructor(pem: string, expectedPublicKeySha256: string) {
    this.publicKey = createPublicKey(pem);
    if (this.publicKey.asymmetricKeyType !== "rsa" || this.publicKey.asymmetricKeyDetails?.modulusLength !== 4096) {
      throw new Error("Offline wrapping requires an RSA-4096 public key");
    }
    const fingerprint = createHash("sha256")
      .update(this.publicKey.export({type: "spki", format: "der"}))
      .digest("hex");
    if (!/^[0-9a-f]{64}$/.test(expectedPublicKeySha256) || fingerprint !== expectedPublicKeySha256) {
      throw new Error("Offline wrapping public key fingerprint does not match");
    }
  }

  async wrap(header: KeyReleaseHeader, dataKey: Uint8Array): Promise<Uint8Array> {
    validateHeader(header);
    if (dataKey.length !== DATA_KEY_BYTES) throw new Error("Bundle data key has the wrong length");
    return publicEncrypt({key: this.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256"}, dataKey);
  }

  async unwrap(): Promise<Uint8Array> {
    throw new Error("Offline public-key wrapping cannot decrypt bundles");
  }
}

/** Trusted-host only. Never select this implementation for an HSE/TEE. */
export class AwsKmsKeyRelease implements KeyRelease {
  readonly type = "aws-kms";
  readonly evidenceFormats: string[] = [];

  constructor(private readonly client?: Pick<KMSClient, "send">) {}

  async unwrap(header: KeyReleaseHeader, encryptedDataKey: Uint8Array): Promise<Uint8Array> {
    const {keyArn, encryptionAlgorithm} = validateHeader(header);
    const client = this.client ?? new KMSClient({region: keyArn.split(":")[3]});
    try {
      const result = await client.send(
        new DecryptCommand({
          KeyId: keyArn,
          EncryptionAlgorithm: encryptionAlgorithm,
          CiphertextBlob: encryptedDataKey,
        })
      );
      if (result.KeyId !== keyArn || result.Plaintext?.length !== DATA_KEY_BYTES) {
        result.Plaintext?.fill(0);
        throw new Error("AWS KMS returned an invalid bundle data key");
      }
      return result.Plaintext;
    } finally {
      if (this.client === undefined) (client as KMSClient).destroy();
    }
  }
}
