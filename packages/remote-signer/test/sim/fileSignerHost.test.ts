import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {test} from "node:test";
import {setTimeout} from "node:timers/promises";
import {OBSERVE_HOST, aws, deployment, hostCommand, playbook} from "./aws.js";
import {assertSignature, assertStatus, createClient, readFixture, readReceipt, runtimeDirectory} from "./utils.js";

test("live AWS host: configuration, idempotence, remount and reboot", {timeout: 1200000}, async (t) => {
  const target = await deployment();
  const fixture = readFixture();
  const receipt = readReceipt();
  const client = createClient(fixture);
  const observe = async (): Promise<Record<string, unknown>> => {
    const observation = JSON.parse(await hostCommand(target.instanceId, OBSERVE_HOST)) as Record<string, unknown>;
    assert.equal(observation.marker, target.name);
    assert.equal(String(observation.volumeSerial).replaceAll("-", ""), target.volumeId.replaceAll("-", ""));
    return observation;
  };
  const checkHistory = async (): Promise<void> => {
    const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
    assertStatus(await client.request(route, {body: fixture.conflict}), 412);
    assert.equal(assertSignature(await client.request(route, {body: fixture.block}), fixture), receipt.signature);
  };
  const stage = async (name: string, run: () => Promise<void>): Promise<void> => {
    let failure: unknown;
    await t.test(name, async () => {
      try {
        await run();
      } catch (error) {
        failure = error;
        throw error;
      }
    });
    // Node subtests report failures without rejecting t.test(); stop dependent mutations here.
    if (failure) throw failure;
  };
  try {
    const initial = await observe();
    await stage("runs the restricted container on the expected persistent disk", async () => {
      const instances = JSON.parse(
        await aws([
          "ec2",
          "describe-instances",
          "--instance-ids",
          target.instanceId,
          "--query",
          "Reservations[].Instances[].{type:InstanceType,architecture:Architecture,ami:ImageId,enclave:EnclaveOptions.Enabled}",
        ])
      ) as unknown;
      fs.writeFileSync(
        path.join(runtimeDirectory(), "host-observation.json"),
        JSON.stringify(
          {observedAt: new Date().toISOString(), instanceId: target.instanceId, instances, ...initial},
          null,
          2
        ),
        {mode: 0o600}
      );
    });
    await stage("bootstrap and deploy reruns preserve the running process", async () => {
      await playbook(target.directory, "bootstrap.yml");
      await playbook(target.directory, "deploy.yml");
      const repeated = await observe();
      assert.equal(repeated.containerId, initial.containerId);
      assert.equal(repeated.startedAt, initial.startedAt);
      await checkHistory();
    });
    await stage("graceful stop, unmount and redeploy preserve signing history", async () => {
      await playbook(target.directory, "shutdown.yml");
      await assert.rejects(client.request("/upcheck", {bearer: null}));
      await playbook(target.directory, "deploy.yml");
      assert.notEqual((await observe()).containerId, initial.containerId);
      await checkHistory();
    });
    await stage("EC2 reboot restores the service, disk and slashing protection", async () => {
      const bootBefore = await hostCommand(target.instanceId, "cat /proc/sys/kernel/random/boot_id");
      await aws(["ec2", "reboot-instances", "--instance-ids", target.instanceId]);
      let recovered = false;
      for (let attempt = 0; attempt < 24; attempt++) {
        await setTimeout(10000);
        try {
          const bootAfter = await hostCommand(target.instanceId, "cat /proc/sys/kernel/random/boot_id");
          if (bootAfter === bootBefore) continue;
          await observe();
          assertStatus(await client.request("/upcheck", {bearer: null}), 200);
          recovered = true;
          break;
        } catch {
          // SSM and the application reconnect independently during boot.
        }
      }
      assert(recovered, "The host did not recover after reboot");
      await checkHistory();
    });
  } finally {
    client.close();
  }
});
