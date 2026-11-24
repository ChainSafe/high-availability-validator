import {createHash} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterAll, beforeAll, describe, expect, it, vi} from "vitest";
import {awsKmsKeyPolicy, parentRolePcr3, readImageMeasurements} from "../../../src/bundle/awsKmsPolicy.js";
import {awsKmsPolicyJson} from "../../../src/cli/cmds/awsKms.js";

const ROLE = "arn:aws:iam::111122223333:role/signer-host";
const ADMIN =
  "arn:aws:iam::111122223333:role/aws-reserved/sso.amazonaws.com/us-east-2/AWSReservedSSO_Admin_0123456789abcdef";
const PCR0 = "a1".repeat(48);
const PCR1 = "b2".repeat(48);
const PCR2 = "c3".repeat(48);

/** What `nitro-cli build-enclave` prints on its standard output (`EnclaveBuildInfo` in its source) */
const buildOutput = (overrides: Record<string, unknown> = {}): Buffer =>
  Buffer.from(
    JSON.stringify({Measurements: {HashAlgorithm: "Sha384 { ... }", PCR0, PCR1, PCR2, ...overrides}}, null, 2)
  );

describe("the KMS key policy", () => {
  it("reads the measurements nitro-cli prints, from build-enclave and from describe-eif", () => {
    expect(readImageMeasurements(buildOutput())).toEqual({pcr0: PCR0, pcr1: PCR1, pcr2: PCR2});
    // describe-eif prints the same object among other fields (`EifDescribeInfo`, flattened)
    const described = {EifVersion: 4, ...JSON.parse(buildOutput().toString()), IsSigned: false, CheckCRC: true};
    expect(readImageMeasurements(Buffer.from(JSON.stringify(described)))).toEqual({pcr0: PCR0, pcr1: PCR1, pcr2: PCR2});
    expect(readImageMeasurements(buildOutput({PCR0: PCR0.toUpperCase()})).pcr0).toBe(PCR0);
  });

  it("refuses a file that is not those measurements", () => {
    expect(() => readImageMeasurements(Buffer.from("Start building the Enclave Image..."))).toThrow("is not JSON");
    expect(() => readImageMeasurements(Buffer.from("{}"))).toThrow("has no Measurements");
    expect(() => readImageMeasurements(buildOutput({PCR1: undefined}))).toThrow("PCR1 must be 96 hex digits");
    expect(() => readImageMeasurements(buildOutput({PCR2: "c3".repeat(32)}))).toThrow("PCR2 must be 96 hex digits");
    // A debug enclave's measurements: a policy for them releases the key to any image
    expect(() => readImageMeasurements(buildOutput({PCR0: "0".repeat(96)}))).toThrow("PCR0 is all zeros");
  });

  it("computes PCR3 from the role as the hypervisor does", () => {
    const expected = createHash("sha384")
      .update(Buffer.concat([Buffer.alloc(48), Buffer.from(ROLE, "utf8")]))
      .digest("hex");
    expect(parentRolePcr3(ROLE)).toBe(expected);
    expect(parentRolePcr3(ROLE)).toMatch(/^[0-9a-f]{96}$/);
    expect(parentRolePcr3(`${ROLE}2`)).not.toBe(expected);
  });

  it("lets the parent's role decrypt only with the attested measurements, and nothing else", () => {
    const policy = awsKmsKeyPolicy({
      measurements: {pcr0: PCR0, pcr1: PCR1, pcr2: PCR2},
      parentRoleArn: ROLE,
      adminArn: ADMIN,
    }) as {Statement: Record<string, unknown>[]};
    expect(policy.Statement).toHaveLength(2);
    const [release, admin] = policy.Statement;
    expect(release).toEqual({
      Sid: "ReleaseToTheAttestedEnclave",
      Effect: "Allow",
      Principal: {AWS: ROLE},
      Action: "kms:Decrypt",
      Resource: "*",
      Condition: {
        StringEqualsIgnoreCase: {
          "kms:RecipientAttestation:ImageSha384": PCR0,
          "kms:RecipientAttestation:PCR1": PCR1,
          "kms:RecipientAttestation:PCR2": PCR2,
          "kms:RecipientAttestation:PCR3": parentRolePcr3(ROLE),
        },
      },
    });
    expect(admin.Principal).toEqual({AWS: ADMIN});
    // The administrator's statement does not let it decrypt, and no statement names the account root
    expect(admin.Action).not.toContain("kms:Decrypt");
    expect(JSON.stringify(policy)).not.toContain(":root");
    expect(JSON.stringify(policy)).not.toContain("kms:*");
  });

  it("refuses principals that are not what the flags ask for", () => {
    const measurements = {pcr0: PCR0, pcr1: PCR1, pcr2: PCR2};
    const policy = (parentRoleArn: string, adminArn: string) => () =>
      awsKmsKeyPolicy({measurements, parentRoleArn, adminArn});
    // An instance profile, a session of the role, the account root
    expect(policy("arn:aws:iam::111122223333:instance-profile/signer-host", ADMIN)).toThrow("--role must be");
    expect(policy("arn:aws:sts::111122223333:assumed-role/signer-host/i-0123", ADMIN)).toThrow("--role must be");
    expect(policy(ROLE, "arn:aws:iam::111122223333:root")).toThrow("--admin must be");
    expect(policy(ROLE, "*")).toThrow("--admin must be");
  });

  describe("aws-kms policy-json", () => {
    let dir: string;
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-kms-policy-"));
    });
    afterAll(() => {
      fs.rmSync(dir, {recursive: true, force: true});
    });

    it("prints the policy for aws kms create-key", async () => {
      const measurements = path.join(dir, "measurements.json");
      fs.writeFileSync(measurements, buildOutput());
      const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const text = await awsKmsPolicyJson.handler?.({measurements, role: ROLE, admin: ADMIN});
      expect(write).toHaveBeenCalledWith(text);
      write.mockRestore();
      expect(JSON.parse(text as string)).toEqual(
        awsKmsKeyPolicy({measurements: {pcr0: PCR0, pcr1: PCR1, pcr2: PCR2}, parentRoleArn: ROLE, adminArn: ADMIN})
      );
    });
  });
});
