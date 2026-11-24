import {createHash} from "node:crypto";
import {isObject} from "./envelope.js";

// The key policy of the KMS key that bundles are encrypted to (04 "aws-kms-nitro"). Printed by
// `aws-kms policy-json` for the administrator to give to `aws kms create-key`. Nothing here
// calls AWS.

/** A measurement is a SHA-384 digest in hex */
const PCR_HEX = /^[0-9a-f]{96}$/;
const PCR_BYTES = 48;
const ROLE_ARN = /^arn:aws:iam::[0-9]{12}:role\/[\w+=,.@/-]{1,512}$/;
const ADMIN_ARN = /^arn:aws:iam::[0-9]{12}:(?:role|user)\/[\w+=,.@/-]{1,512}$/;

/** The three measurements of an enclave image, as `nitro-cli` prints them */
export interface ImageMeasurements {
  pcr0: string;
  pcr1: string;
  pcr2: string;
}

/**
 * Read the measurements from what `nitro-cli build-enclave` or `nitro-cli describe-eif`
 * prints: a JSON object with `Measurements: {PCR0, PCR1, PCR2}`.
 */
export function readImageMeasurements(file: Uint8Array): ImageMeasurements {
  let output: unknown;
  try {
    output = JSON.parse(Buffer.from(file).toString("utf8"));
  } catch {
    throw new Error("Measurements file is not JSON: it must be the output of nitro-cli build-enclave or describe-eif");
  }
  const measurements = isObject(output) ? output.Measurements : undefined;
  if (!isObject(measurements)) {
    throw new Error("Measurements file has no Measurements: not the output of nitro-cli build-enclave or describe-eif");
  }
  const read = (name: string): string => {
    const value = measurements[name];
    if (typeof value !== "string" || !PCR_HEX.test(value.toLowerCase())) {
      throw new Error(`Measurements file: ${name} must be 96 hex digits`);
    }
    // An enclave started in debug mode reports zeros. A policy for zeros releases the key to
    // any image started that way.
    if (/^0+$/.test(value)) throw new Error(`Measurements file: ${name} is all zeros, the value of a debug enclave`);
    return value.toLowerCase();
  };
  return {pcr0: read("PCR0"), pcr1: read("PCR1"), pcr2: read("PCR2")};
}

/**
 * PCR3 as the hypervisor computes it: SHA-384 of 48 zero bytes followed by the ARN of the IAM
 * role of the parent instance (AWS Nitro Enclaves user guide, "Cryptographic attestation").
 */
export function parentRolePcr3(parentRoleArn: string): string {
  return createHash("sha384").update(new Uint8Array(PCR_BYTES)).update(parentRoleArn, "utf8").digest("hex");
}

export interface AwsKmsKeyPolicyOptions {
  measurements: ImageMeasurements;
  /** IAM role of the parent instance: the role itself, not its instance profile or a session */
  parentRoleArn: string;
  /** The IAM role or user that creates the key and may change its policy later */
  adminArn: string;
}

/**
 * Two statements and no more:
 *
 * - the parent's role may call `Decrypt`, and only with an attestation document of this image
 *   running on an instance with this role. Without the condition the parent could decrypt the
 *   bundle itself;
 * - the administrator may manage the key and export its public key.
 *
 * There is no statement for the account root: it would let IAM policies in the account grant
 * `Decrypt` without the condition.
 */
export function awsKmsKeyPolicy(opts: AwsKmsKeyPolicyOptions): Record<string, unknown> {
  const {measurements, parentRoleArn, adminArn} = opts;
  if (!ROLE_ARN.test(parentRoleArn)) {
    throw new Error("--role must be the ARN of the parent instance's IAM role: arn:aws:iam::<account>:role/<name>");
  }
  if (!ADMIN_ARN.test(adminArn)) {
    throw new Error("--admin must be the ARN of an IAM role or user: arn:aws:iam::<account>:role/<name>");
  }
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ReleaseToTheAttestedEnclave",
        Effect: "Allow",
        Principal: {AWS: parentRoleArn},
        Action: "kms:Decrypt",
        Resource: "*",
        Condition: {
          StringEqualsIgnoreCase: {
            "kms:RecipientAttestation:ImageSha384": measurements.pcr0,
            "kms:RecipientAttestation:PCR1": measurements.pcr1,
            "kms:RecipientAttestation:PCR2": measurements.pcr2,
            "kms:RecipientAttestation:PCR3": parentRolePcr3(parentRoleArn),
          },
        },
      },
      {
        Sid: "AdministerTheKey",
        Effect: "Allow",
        Principal: {AWS: adminArn},
        Action: [
          "kms:DescribeKey",
          "kms:GetPublicKey",
          "kms:GetKeyPolicy",
          "kms:PutKeyPolicy",
          "kms:ScheduleKeyDeletion",
          "kms:CancelKeyDeletion",
        ],
        Resource: "*",
      },
    ],
  };
}
