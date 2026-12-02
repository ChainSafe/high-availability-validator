import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {setTimeout} from "node:timers/promises";
import {promisify} from "node:util";

const exec = promisify(execFile);
export async function aws(args: string[]): Promise<string> {
  assert(process.env.AWS_PROFILE, "Set AWS_PROFILE explicitly");
  return (
    await exec("aws", [...args, "--profile", process.env.AWS_PROFILE, "--region", "us-east-2", "--output", "json"], {
      timeout: 60000,
      maxBuffer: 2 * 1024 * 1024,
    })
  ).stdout;
}

/** Require the account pinned by the initialized, private Terraform backend settings. */
export function readStateBackend(directory: string): {account: string; bucket: string; key: string} {
  const {backend} = JSON.parse(fs.readFileSync(path.join(directory, ".terraform/terraform.tfstate"), "utf8"));
  assert.equal(backend.type, "s3");
  const config = backend.config;
  assert.equal(config.region, "us-east-2");
  assert.equal(config.encrypt, true);
  assert.equal(config.use_lockfile, true);
  assert.equal(config.allowed_account_ids?.length, 1, "Pin exactly one account in private backend.hcl");
  const account: string = config.allowed_account_ids[0];
  assert(typeof account === "string" && /^[0-9]{12}$/.test(account));
  assert(typeof config.bucket === "string" && config.bucket.length > 0);
  assert(typeof config.key === "string" && config.key.length > 0);
  return {account, bucket: config.bucket, key: config.key};
}

export async function deployment(): Promise<{directory: string; instanceId: string; name: string; volumeId: string}> {
  const directory = process.env.SIM_DEPLOYMENT_DIR;
  assert(directory && path.isAbsolute(directory), "Set SIM_DEPLOYMENT_DIR to the deployed admin directory");
  const inventory = JSON.parse(fs.readFileSync(path.join(directory, "inventory.json"), "utf8")) as {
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
  const role = variables.bootstrap_admin_role_arn;
  assert.equal(caller.Account, role.split(":")[4]);
  assert(
    caller.Arn.startsWith(`arn:aws:sts::${caller.Account}:assumed-role/${role.split("/").at(-1)}/`),
    "Use the inventory's bootstrap administrator role"
  );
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
  console.log(`Starting Ansible ${name}`);
  const execution = exec(
    "ansible-playbook",
    ["-i", "inventory.json", name, ...(name === "deploy.yml" ? ["-e", "@runtime/application.yml"] : [])],
    {
      cwd: directory,
      timeout: 1200000,
      signal,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        ANSIBLE_CONFIG: path.resolve(directory, "../../../ansible/ansible.cfg"),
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
