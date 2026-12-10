import assert from "node:assert/strict";
import {test} from "node:test";
import {setTimeout} from "node:timers/promises";
import {OBSERVE_HOST, deployment, hostCommand} from "./aws.js";
import {assertRetainedHistory, assertStatus, createClient, readFixture} from "./utils.js";

test("live AWS signer: systemd recovers from SIGKILL without losing signing history", {timeout: 180000}, async () => {
  const target = await deployment();
  const fixture = readFixture();
  const client = createClient(fixture);
  const observe = async (): Promise<{containerId: string}> => {
    const observation = JSON.parse(await hostCommand(target.instanceId, OBSERVE_HOST)) as {
      marker: string;
      volumeSerial: string;
      containerId: string;
    };
    assert.equal(observation.marker, target.name);
    assert.equal(observation.volumeSerial.replaceAll("-", ""), target.volumeId.replaceAll("-", ""));
    return observation;
  };
  try {
    await assertRetainedHistory(client, fixture);
    const before = await observe();
    await hostCommand(target.instanceId, "docker kill --signal=KILL remote-signer-file");
    let recovered = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      await setTimeout(5000);
      try {
        assert.notEqual((await observe()).containerId, before.containerId);
        assertStatus(await client.request("/upcheck", {bearer: null}), 200);
        recovered = true;
        break;
      } catch {
        // Docker removal/recreation and HTTPS readiness are separate steps.
      }
    }
    assert(recovered, "systemd did not replace the killed signer with a healthy container");
    await assertRetainedHistory(client, fixture);
  } finally {
    client.close();
  }
});
