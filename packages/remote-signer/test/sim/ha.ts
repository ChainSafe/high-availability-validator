import assert from "node:assert/strict";
import {execFile, execFileSync, spawn} from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {setTimeout} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {aws, readStateBackend} from "./aws.js";
import {type Fixture, createClient} from "./utils.js";

const exec = promisify(execFile);
export type HaDeployment = {
  directory: string;
  name: string;
  ids: string[];
  targetGroup: string;
  instances: unknown[];
  tables: {slashing: string; history: string};
};

export function logCloudEvent(action: string, resource: string, identity: string): void {
  const directory = fileURLToPath(new URL("../../../../infrastructure/aws/", import.meta.url));
  execFileSync(
    "python3",
    [
      "-c",
      `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("journal", "log-terraform.py")
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)
journal.append("ha-dynamodb-signer", *json.load(sys.stdin))
`,
    ],
    {cwd: directory, input: JSON.stringify([action, resource, identity]), stdio: ["pipe", "pipe", "pipe"]}
  );
}

export async function haDeployment(): Promise<HaDeployment> {
  const directory = process.env.SIM_DEPLOYMENT_DIR;
  assert(directory && path.isAbsolute(directory), "Set SIM_DEPLOYMENT_DIR to the deployed HA admin directory");
  assert(process.env.AWS_PROFILE, "Set AWS_PROFILE explicitly");
  const inventory = JSON.parse(fs.readFileSync(path.join(directory, "inventory.json"), "utf8"));
  const variables = inventory.all.vars;
  assert.equal(variables.deployment_kind, "ha-dynamodb-signer");
  assert.equal(variables.signer_tee, "none");
  assert(/^test-[a-z0-9-]+$/.test(variables.deployment_name));
  const identity = JSON.parse(await aws(["sts", "get-caller-identity"]));
  assert.equal(identity.Account, readStateBackend(directory).account);
  assert.equal(variables.bootstrap_admin_role_arn.split(":")[4], identity.Account);
  assert(
    identity.Arn.startsWith(
      `arn:aws:sts::${identity.Account}:assumed-role/${variables.bootstrap_admin_role_arn.split("/").at(-1)}/`
    )
  );
  const hosts = inventory.all.children.managed_hosts.children.signers.hosts;
  assert.deepEqual(Object.keys(hosts).sort(), ["signer-a", "signer-b", "signer-c"]);
  const ids = Object.keys(hosts)
    .sort()
    .map((name) => hosts[name].ansible_host as string);
  assert.equal(new Set(ids).size, 3);
  assert(ids.every((id) => /^i-[0-9a-f]+$/.test(id)));
  const outputs = JSON.parse(
    (await exec(process.env.TERRAFORM ?? "terraform", ["output", "-json"], {cwd: directory, timeout: 60000})).stdout
  );
  assert.deepEqual(Object.values(outputs.instance_ids.value).sort(), [...ids].sort());
  assert.equal(outputs.application_config.value.tee, "none");
  assert.equal(outputs.application_config.value.store.slashing_table, variables.signer_slashing_table);
  assert.equal(outputs.application_config.value.store.history_table, variables.signer_history_table);
  const targetGroup: string = outputs.target_group_arn.value;
  assert(targetGroup.startsWith(`arn:aws:elasticloadbalancing:us-east-2:${identity.Account}:targetgroup/`));
  const described = JSON.parse(await aws(["ec2", "describe-instances", "--instance-ids", ...ids]));
  const instances = described.Reservations.flatMap((r: {Instances: Record<string, unknown>[]}) => r.Instances);
  assert.equal(instances.length, 3);
  for (const instance of instances) {
    assert.equal(instance.InstanceType, "t4g.micro");
    assert.equal(instance.EnclaveOptions.Enabled, false);
    assert(
      instance.Tags.some(
        (t: {Key: string; Value: string}) => t.Key === "Deployment" && t.Value === variables.deployment_name
      )
    );
  }
  return {
    directory,
    name: variables.deployment_name,
    ids,
    targetGroup,
    tables: {slashing: variables.signer_slashing_table, history: variables.signer_history_table},
    instances: instances.map((i: Record<string, unknown>) => ({
      id: i.InstanceId,
      type: i.InstanceType,
      ami: i.ImageId,
      placement: i.Placement,
      architecture: i.Architecture,
    })),
  };
}

export async function waitForHealthy(deployment: HaDeployment, expected: string[]): Promise<void> {
  for (let attempt = 0; attempt < 36; attempt++) {
    const health = JSON.parse(
      await aws(["elbv2", "describe-target-health", "--target-group-arn", deployment.targetGroup])
    );
    const healthy = health.TargetHealthDescriptions.filter(
      (t: {TargetHealth: {State: string}}) => t.TargetHealth.State === "healthy"
    )
      .map((t: {Target: {Id: string}}) => t.Target.Id)
      .sort();
    if (JSON.stringify(healthy) === JSON.stringify([...expected].sort())) return;
    await setTimeout(5000);
  }
  throw new Error(`NLB did not converge to ${expected.length} healthy targets`);
}

export async function openReplica(
  instanceId: string,
  fixture: Fixture
): Promise<{client: ReturnType<typeof createClient>; close(): Promise<void>}> {
  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = (reservation.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())));
  assert(process.env.AWS_PROFILE, "Set AWS_PROFILE explicitly");
  const child = spawn(
    "aws",
    [
      "ssm",
      "start-session",
      "--target",
      instanceId,
      "--document-name",
      "AWS-StartPortForwardingSession",
      "--parameters",
      JSON.stringify({portNumber: ["9000"], localPortNumber: [String(port)]}),
      "--profile",
      process.env.AWS_PROFILE,
      "--region",
      "us-east-2",
    ],
    {stdio: "pipe", detached: true}
  );
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let session: string | undefined;
  let output = "";
  let spawnError: Error | undefined;
  child.on("error", (error) => {
    spawnError = error;
  });
  child.stderr.resume();
  child.stdout.on("data", (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-8192);
    session ??= /Starting session with SessionId:\s*([A-Za-z0-9@._-]+)/.exec(output)?.[1];
  });
  const client = createClient(fixture, 4, {hostname: "127.0.0.1", port});
  let closing: Promise<void> | undefined;
  const closeOnce = async (): Promise<void> => {
    client.close();
    const errors: unknown[] = [];
    try {
      if (session) {
        await aws(["ssm", "terminate-session", "--session-id", session]);
        logCloudEvent("terminate", "SSM test port-forward session", `${session}; instance=${instanceId}`);
      }
    } catch (error) {
      errors.push(error);
    }
    // Terminating the remote session normally closes the plugin and CLI too. Wait for
    // that exit before signaling a local process; the process group may already be gone.
    await Promise.race([exited, setTimeout(5000)]);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
        await Promise.race([exited, setTimeout(5000)]);
        assert(child.exitCode !== null || child.signalCode !== null, "SSM CLI did not exit after termination");
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Close the test SSM session");
  };
  const close = (): Promise<void> => (closing ??= closeOnce());
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (spawnError) throw spawnError;
      assert.equal(child.exitCode, null, "SSM port-forward process exited before readiness");
      if (session) {
        logCloudEvent(
          "create",
          "SSM test port-forward session",
          `${session}; instance=${instanceId}; remote-port=9000`
        );
        for (let ready = 0; ready < 20; ready++) {
          try {
            assert.equal((await client.request("/upcheck", {bearer: null})).status, 200);
            return {client, close};
          } catch (error) {
            if (ready === 19) throw error;
            await setTimeout(1000);
          }
        }
      }
      await setTimeout(1000);
    }
    throw new Error("SSM session did not start");
  } catch (error) {
    await close();
    throw error;
  }
}

export const OBSERVE_HA_HOST = `set -eu
python3 - <<'PY'
import json, os, platform, subprocess
def run(*args): return subprocess.check_output(args, text=True).strip()
c = json.loads(run('docker', 'inspect', 'remote-signer-dynamodb'))[0]
assert c['Config']['User'] == '1000:1000'
assert c['HostConfig']['ReadonlyRootfs'] and 'ALL' in c['HostConfig']['CapDrop']
assert 'no-new-privileges' in c['HostConfig']['SecurityOpt']
assert c['HostConfig']['NetworkMode'] == 'host'
assert c['State']['Running'] and not c['State']['OOMKilled']
assert run('systemctl', 'is-active', 'remote-signer-dynamodb') == 'active'
assert run('systemctl', 'is-enabled', 'remote-signer-dynamodb') == 'enabled'
assert not any(':8008 ' in line for line in run('ss', '-lnt').splitlines())
image = json.loads(run('docker', 'image', 'inspect', c['Image']))[0]
print(json.dumps({'architecture': platform.machine(), 'cpus': os.cpu_count(),
  'memoryKiB': int(open('/proc/meminfo').readline().split()[1]),
  'bootId': open('/proc/sys/kernel/random/boot_id').read().strip(),
  'containerId': c['Id'], 'startedAt': c['State']['StartedAt'], 'imageId': c['Image'],
  'imageDigests': image.get('RepoDigests', []), 'source': image['Config'].get('Labels', {}),
  'marker': open('/etc/remote-signer-test-deployment').read().strip()}))
PY`;
