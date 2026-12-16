import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {setTimeout} from "node:timers/promises";
import {promisify} from "node:util";

const exec = promisify(execFile);
/** Explicit operator inputs, independent of Terraform backend implementation details. */
export function readAwsTarget(): {account: string; region: string} {
  const account = process.env.AWS_EXPECTED_ACCOUNT_ID;
  const region = process.env.AWS_REGION;
  assert(account && /^\d{12}$/.test(account), "Set AWS_EXPECTED_ACCOUNT_ID to exactly one 12-digit account");
  assert(region && /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region), "Set AWS_REGION explicitly");
  return {account, region};
}

export function inventoryPath(): string {
  const inventory = process.env.SIM_INVENTORY;
  assert(inventory && path.isAbsolute(inventory), "Set SIM_INVENTORY to an absolute inventory JSON path");
  return inventory;
}

export function logCloudEvent(deployment: string, action: string, resource: string, identity: string): void {
  const journal = process.env.AWS_RESOURCE_LOG;
  assert(journal && path.isAbsolute(journal), "Set AWS_RESOURCE_LOG to an absolute private JSONL file path");
  fs.mkdirSync(path.dirname(journal), {recursive: true, mode: 0o700});
  const fd = fs.openSync(
    journal,
    fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW,
    0o600
  );
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(
      fd,
      `${JSON.stringify({time: new Date().toISOString(), deployment, action, resource, identity})}\n`
    );
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export async function aws(args: string[]): Promise<string> {
  const {region} = readAwsTarget();
  return (
    await exec("aws", [...args, "--region", region, "--output", "json"], {
      timeout: 60000,
      maxBuffer: 2 * 1024 * 1024,
    })
  ).stdout;
}

export async function deployment(): Promise<{directory: string; instanceId: string; name: string; volumeId: string}> {
  const directory = process.env.SIM_DEPLOYMENT_DIR;
  assert(directory && path.isAbsolute(directory), "Set SIM_DEPLOYMENT_DIR to the deployed Terraform root");
  const inventory = JSON.parse(fs.readFileSync(inventoryPath(), "utf8")) as {
    all: {
      vars: {deployment_kind: string; deployment_name: string; bootstrap_admin_role_arn: string};
      children: {
        managed_hosts: {children: {signers: {hosts: Record<string, {ansible_host: string; data_volume_id: string}>}}};
      };
    };
  };
  const variables = inventory.all.vars;
  assert.equal(variables.deployment_kind, "single-file-signer");
  assert(/^test-[a-z0-9-]+$/.test(variables.deployment_name));
  const caller = JSON.parse(await aws(["sts", "get-caller-identity"])) as {Account: string; Arn: string};
  assert.equal(caller.Account, readAwsTarget().account);
  const role = variables.bootstrap_admin_role_arn;
  assert.equal(caller.Account, role.split(":")[4]);
  assert(
    caller.Arn.startsWith(`arn:aws:sts::${caller.Account}:assumed-role/${role.split("/").at(-1)}/`),
    "Use the inventory's bootstrap administrator role"
  );
  logCloudEvent(variables.deployment_name, "verify target", "AWS installation", caller.Account);
  const hosts = inventory.all.children.managed_hosts.children.signers.hosts;
  assert.deepEqual(Object.keys(hosts), ["signer-a"]);
  const host = hosts["signer-a"];
  assert(/^i-[0-9a-f]+$/.test(host.ansible_host));
  assert(/^vol-[0-9a-f]+$/.test(host.data_volume_id));
  return {directory, instanceId: host.ansible_host, volumeId: host.data_volume_id, name: variables.deployment_name};
}

export async function playbook(
  directory: string,
  name: "bootstrap.yml" | "deploy.yml" | "shutdown.yml",
  signal?: AbortSignal
): Promise<void> {
  const runtime = process.env.SIM_RUNTIME;
  assert(runtime && path.isAbsolute(runtime), "Set SIM_RUNTIME to an absolute private runtime directory");
  console.log(`Starting Ansible ${name}`);
  const execution = exec(
    "ansible-playbook",
    [
      "-i",
      inventoryPath(),
      name,
      "-e",
      JSON.stringify({runtime_directory: runtime}),
      ...(name === "deploy.yml" ? ["-e", `@${path.join(runtime, "application.yml")}`] : []),
    ],
    {
      cwd: directory,
      timeout: 1200000,
      signal,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        ANSIBLE_CONFIG: process.env.ANSIBLE_CONFIG ?? path.resolve(directory, "../../ansible/ansible.cfg"),
        PYTHONUNBUFFERED: "1",
      },
    }
  );
  // Report task names, never module output (which may contain private runtime material).
  let pending = "";
  execution.child.stdout?.on("data", (chunk: string) => {
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (line.startsWith("TASK [")) console.log(`${name}: ${line}`);
    }
  });
  await execution;
  console.log(`Completed Ansible ${name}`);
}

export async function hostCommand(instanceId: string, script: string): Promise<string> {
  logCloudEvent("simulation", "execute attempt", "SSM Run Command", `instance=${instanceId}`);
  const sent = JSON.parse(
    await aws([
      "ssm",
      "send-command",
      "--instance-ids",
      instanceId,
      "--document-name",
      "AWS-RunShellScript",
      "--timeout-seconds",
      "60",
      "--parameters",
      JSON.stringify({commands: [script]}),
    ])
  ) as {Command: {CommandId: string}};
  logCloudEvent("simulation", "execute", "SSM Run Command", `${sent.Command.CommandId}; instance=${instanceId}`);
  for (let i = 0; i < 45; i++) {
    await setTimeout(2000);
    let result: {Status: string; StandardOutputContent: string; StandardErrorContent: string};
    try {
      result = JSON.parse(
        await aws([
          "ssm",
          "get-command-invocation",
          "--command-id",
          sent.Command.CommandId,
          "--instance-id",
          instanceId,
        ])
      ) as typeof result;
    } catch (error) {
      if (String(error).includes("InvocationDoesNotExist")) continue;
      throw error;
    }
    if (["Pending", "InProgress", "Delayed"].includes(result.Status)) continue;
    assert.equal(result.Status, "Success", `Host check failed: ${result.StandardErrorContent}`);
    return result.StandardOutputContent;
  }
  throw new Error("SSM command did not complete within 90 seconds");
}

export const OBSERVE_HOST = `set -eu
python3 - <<'PY'
import json, os, platform, subprocess
def run(*args):
    return subprocess.check_output(args, text=True).strip()
container = json.loads(run('docker', 'inspect', 'remote-signer-file'))[0]
# Inspect only non-secret properties. Docker's full Config.Env contains the bundle passphrase.
assert container['Config']['User'] == '1000:1000'
assert container['HostConfig']['ReadonlyRootfs']
assert 'ALL' in container['HostConfig']['CapDrop']
assert 'no-new-privileges' in container['HostConfig']['SecurityOpt']
assert container['HostConfig']['NetworkMode'] == 'host'
assert container['State']['Running'] and not container['State']['OOMKilled']
assert run('systemctl', 'is-active', 'remote-signer-file.service') == 'active'
assert run('systemctl', 'is-enabled', 'remote-signer-file.service') == 'enabled'
mount = json.loads(run('findmnt', '-J', '-T', '/var/lib/signer-postgres/signer', '-o', 'TARGET,SOURCE,FSTYPE,UUID'))['filesystems'][0]
assert mount['target'] == '/var/lib/signer-postgres' and mount['fstype'] == 'xfs'
assert any(m['Destination'] == '/data' and m['Source'] == '/var/lib/signer-postgres/signer' and m['RW'] for m in container['Mounts'])
assert not any(':8008 ' in line for line in run('ss', '-lnt').splitlines())
image = json.loads(run('docker', 'image', 'inspect', container['Image']))[0]
print(json.dumps({'architecture': platform.machine(), 'cpus': os.cpu_count(),
  'memoryKiB': int(open('/proc/meminfo').readline().split()[1]),
  'containerId': container['Id'], 'startedAt': container['State']['StartedAt'],
  'restartCount': container['RestartCount'], 'imageId': container['Image'],
  'imageDigests': image.get('RepoDigests', []), 'source': image['Config'].get('Labels', {}),
  'mount': mount, 'volumeSerial': run('lsblk', '-ndo', 'SERIAL', mount['source']),
  'marker': open('/etc/remote-signer-test-deployment').read().strip()}))
PY`;
