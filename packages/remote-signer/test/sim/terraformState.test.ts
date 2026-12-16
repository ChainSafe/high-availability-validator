import assert from "node:assert/strict";
import {execFile, spawn} from "node:child_process";
import path from "node:path";
import {test} from "node:test";
import {setTimeout} from "node:timers/promises";
import {promisify} from "node:util";
import {aws, logCloudEvent, readAwsTarget} from "./aws.js";

const exec = promisify(execFile);
const terraform = process.env.TERRAFORM ?? "terraform";

test("live Terraform state encryption, versioning and exclusive locking", {
  skip: process.env.SIM_TERRAFORM_STATE !== "1",
  timeout: 180000,
}, async () => {
  const directory = process.env.SIM_STATE_DIR;
  const variables = process.env.SIM_STATE_VARS;
  const key = process.env.SIM_STATE_KEY;
  assert(directory && path.isAbsolute(directory), "Set SIM_STATE_DIR to the initialized state-bucket Terraform root");
  assert(variables && path.isAbsolute(variables), "Set SIM_STATE_VARS to its private Terraform variable file");
  assert(key, "Set SIM_STATE_KEY to the exact existing state object key");
  const {account, region} = readAwsTarget();
  const run = (args: string[]) => exec(terraform, args, {cwd: directory, timeout: 60000, maxBuffer: 2 * 1024 * 1024});
  const outputs = JSON.parse((await run(["output", "-json"])).stdout);
  const bucket: string = outputs.bucket_name.value;
  assert(typeof bucket === "string" && bucket.length > 0);
  assert.equal(outputs.region.value, region);
  const administrators: string[] = outputs.administrator_arns.value;
  const roles = administrators.filter((arn) => arn.startsWith(`arn:aws:iam::${account}:role/`));
  assert.equal(roles.length, 1, "Expected the state foundation's single administrator role");
  const role = roles[0];
  const caller = JSON.parse(await aws(["sts", "get-caller-identity"]));
  assert.equal(caller.Account, account);
  assert(caller.Arn.startsWith(`arn:aws:sts::${account}:assumed-role/${role.split("/").at(-1)}/`));
  const s3 = async (operation: string, args: string[] = []) =>
    JSON.parse(await aws(["s3api", operation, "--bucket", bucket, "--expected-bucket-owner", account, ...args]));
  assert.equal((await s3("get-bucket-versioning")).Status, "Enabled");
  const blocked = (await s3("get-public-access-block")).PublicAccessBlockConfiguration;
  assert.deepEqual(blocked, {
    BlockPublicAcls: true,
    IgnorePublicAcls: true,
    BlockPublicPolicy: true,
    RestrictPublicBuckets: true,
  });
  assert.equal(
    (await s3("get-bucket-ownership-controls")).OwnershipControls.Rules[0].ObjectOwnership,
    "BucketOwnerEnforced"
  );
  const policy = JSON.parse((await s3("get-bucket-policy")).Policy);
  assert.equal(policy.Statement.find((s: {Sid: string}) => s.Sid === "DenyInsecureTransport").Effect, "Deny");
  const restricted = policy.Statement.find((s: {Sid: string}) => s.Sid === "DenyOtherPrincipals");
  assert.equal(restricted.Effect, "Deny");
  assert.deepEqual(
    new Set(restricted.Condition.ArnNotEquals["aws:PrincipalArn"]),
    new Set([role, `arn:aws:iam::${account}:root`])
  );
  const head = await s3("head-object", ["--key", key]);
  assert.equal(head.ServerSideEncryption, "AES256");
  assert(head.VersionId && head.VersionId !== "null");
  const before = JSON.parse((await run(["state", "pull"])).stdout);
  assert.equal(before.resources.length, 6);
  logCloudEvent("terraform-state", "begin", "state lock verification", `s3://${bucket}/${key}`);
  try {
    // Console holds a real Terraform state lock while waiting for input. No apply is performed.
    const holder = spawn(terraform, ["console", "-no-color", `-var-file=${variables}`], {
      cwd: directory,
      stdio: "pipe",
    });
    let errors = "";
    holder.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    holder.stdout.resume();
    const closed = new Promise<void>((resolve, reject) => {
      holder.once("error", reject);
      holder.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`Lock holder failed (${code}): ${errors}`))
      );
    });
    // Handle early child failure immediately; await the same promise during cleanup.
    void closed.catch(() => {});
    try {
      let acquired = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        assert(holder.exitCode === null, `Lock holder exited: ${errors}`);
        try {
          await s3("head-object", ["--key", `${key}.tflock`]);
          acquired = true;
          break;
        } catch (error) {
          if (!String(error).includes("404")) throw error;
        }
        await setTimeout(500);
      }
      assert(acquired, "Terraform console did not acquire its lock");
      await assert.rejects(
        run(["plan", `-var-file=${variables}`, "-input=false", "-no-color", "-lock-timeout=2s"]),
        /Error acquiring the state lock/
      );
    } finally {
      holder.stdin.end("exit\n");
      const kill = globalThis.setTimeout(() => holder.kill("SIGTERM"), 10000);
      try {
        await closed;
      } finally {
        clearTimeout(kill);
      }
    }
    await assert.rejects(s3("head-object", ["--key", `${key}.tflock`]), /404/);
    const plan = await run([
      "plan",
      `-var-file=${variables}`,
      "-input=false",
      "-no-color",
      "-detailed-exitcode",
      "-lock-timeout=5s",
    ]);
    assert.match(plan.stdout, /No changes/);
    const after = JSON.parse((await run(["state", "pull"])).stdout);
    assert.deepEqual(after, before, "Read-only lock checks must preserve the remote state");
    console.log(
      JSON.stringify({
        bucket,
        key,
        stateVersion: head.VersionId,
        resources: before.resources.length,
        encryption: head.ServerSideEncryption,
        contentionRejected: true,
        lockReleased: true,
        noChanges: true,
      })
    );
  } finally {
    logCloudEvent(
      "terraform-state",
      "end",
      "state lock verification",
      `s3://${bucket}/${key}; inspect lock on failure`
    );
  }
});
