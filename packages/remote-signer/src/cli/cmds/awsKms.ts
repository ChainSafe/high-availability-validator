import fs from "node:fs";
import {CliCommand, CliCommandOptions} from "@lodestar/utils";
import {awsKmsKeyPolicy, readImageMeasurements} from "../../bundle/awsKmsPolicy.js";

// What the administrator of the KMS key runs. Nothing here connects to AWS: it prints JSON for
// the AWS CLI.

type PolicyJsonArgs = {measurements: string; role: string; admin: string};

const policyJsonOptions: CliCommandOptions<PolicyJsonArgs> = {
  measurements: {
    description: "File with the output of `nitro-cli build-enclave` or `nitro-cli describe-eif` for the signer image",
    type: "string",
    demandOption: true,
  },
  role: {
    description: "ARN of the IAM role of the parent instance. Only this role, from this image, gets the bundle's key",
    type: "string",
    demandOption: true,
  },
  admin: {
    description: "ARN of the IAM role or user that creates the key and may change its policy",
    type: "string",
    demandOption: true,
  },
};

/** Returns the JSON text, for tests. The CLI prints it. */
export const awsKmsPolicyJson: CliCommand<PolicyJsonArgs, Record<never, never>, string> = {
  command: "policy-json",
  describe:
    "Print the key policy of the KMS key that bundles are encrypted to, as input of `aws kms create-key --policy`. " +
    "It lets the parent's role decrypt only from inside an enclave that runs the measured image",
  examples: [
    {
      command:
        "aws-kms policy-json --measurements measurements.json " +
        "--role arn:aws:iam::111122223333:role/signer-host --admin arn:aws:iam::111122223333:role/Admin > key-policy.json",
      description:
        "Then: aws kms create-key --key-spec RSA_4096 --key-usage ENCRYPT_DECRYPT --policy file://key-policy.json",
    },
  ],
  options: policyJsonOptions,
  handler: async (args) => {
    const policy = awsKmsKeyPolicy({
      measurements: readImageMeasurements(fs.readFileSync(args.measurements)),
      parentRoleArn: args.role,
      adminArn: args.admin,
    });
    const text = `${JSON.stringify(policy, null, 2)}\n`;
    process.stdout.write(text);
    return text;
  },
};

export const awsKms: CliCommand = {
  command: "aws-kms <command>",
  describe: "Prepare the AWS KMS key that bundles are encrypted to. Run on an operator machine",
  subcommands: [awsKmsPolicyJson],
};
