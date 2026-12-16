import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {after, before, describe, test} from "node:test";
import {setTimeout} from "node:timers/promises";
import {createBeaconConfig} from "@lodestar/config";
import {DOMAIN_BEACON_PROPOSER} from "@lodestar/params";
import {ssz} from "@lodestar/types";
import {getNetworkGenesis, resolveNetwork} from "../../src/network.js";
import {aws, hostCommand, playbook} from "./aws.js";
import {type HaDeployment, OBSERVE_HA_HOST, haDeployment, logCloudEvent, openReplica, waitForHealthy} from "./ha.js";
import {
  type Response,
  type SignRequest,
  assertRetainedHistory,
  assertSignature,
  assertStatus,
  createClient,
  readFixture,
  runtimeDirectory,
} from "./utils.js";

const rule = "-p tcp --dport 443 -m owner --uid-owner 1000 -m comment --comment remote-signer-ha-sim -j REJECT";
const assertStoreUnavailable = (response: Response): void => {
  assertStatus(response, 500);
  assert.deepEqual(JSON.parse(response.data), {code: "STORE_UNAVAILABLE", message: "STORE_UNAVAILABLE"});
};
const unblock = `if iptables -C OUTPUT ${rule} 2>/dev/null; then iptables -D OUTPUT ${rule}; fi`;

describe("live host-trusted HA DynamoDB signers", {concurrency: false, timeout: 2400000}, () => {
  const fixture = readFixture();
  const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
  let deployment: HaDeployment;
  const replicas: Awaited<ReturnType<typeof openReplica>>[] = [];
  const evidence: Record<string, unknown> = {started: new Date().toISOString(), cases: []};
  const passed = (name: string): void => {
    (evidence.cases as string[]).push(name);
  };
  const save = (): void =>
    fs.writeFileSync(path.join(runtimeDirectory(), "ha-results.json"), JSON.stringify(evidence, null, 2), {
      mode: 0o600,
    });
  const nlbHistory = async (): Promise<void> => {
    const client = createClient(fixture);
    try {
      await assertRetainedHistory(client, fixture);
    } finally {
      client.close();
    }
  };

  before(async () => {
    deployment = await haDeployment();
    evidence.instances = deployment.instances;
    evidence.endpoint = fixture.endpoint;
    evidence.targetGroup = deployment.targetGroup;
    await waitForHealthy(deployment, deployment.ids);
    for (const id of deployment.ids) replicas.push(await openReplica(id, fixture));
  });

  after(async () => {
    const cleanup = [];
    if (deployment) {
      for (const id of deployment.ids)
        cleanup.push(hostCommand(id, `set -eu\n${unblock}\nsystemctl start remote-signer-dynamodb`));
    }
    for (const replica of replicas) cleanup.push(replica.close());
    const results = await Promise.allSettled(cleanup);
    evidence.finished = new Date().toISOString();
    evidence.cleanupSucceeded = results.every((r) => r.status === "fulfilled");
    save();
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((r) => r.reason),
        "Restore hosts and close test sessions"
      );
  });

  test("all three exact replicas share the NLB's durable block and attestation history", async () => {
    const observed = [];
    for (let i = 0; i < replicas.length; i++) {
      await assertRetainedHistory(replicas[i].client, fixture);
      const observation = JSON.parse(await hostCommand(deployment.ids[i], OBSERVE_HA_HOST));
      assert.equal(observation.marker, deployment.name);
      observed.push(observation);
    }
    evidence.hosts = observed;
    passed("three replicas share retained history and hardened container configuration");
  });

  test("bootstrap and deploy reruns preserve every running container", async (context) => {
    const before = await Promise.all(
      deployment.ids.map(async (id) => JSON.parse(await hostCommand(id, OBSERVE_HA_HOST)))
    );
    await playbook(deployment.directory, "bootstrap.yml", context.signal);
    await playbook(deployment.directory, "deploy.yml", context.signal);
    for (let i = 0; i < deployment.ids.length; i++) {
      const after = JSON.parse(await hostCommand(deployment.ids[i], OBSERVE_HA_HOST));
      assert.equal(after.containerId, before[i].containerId);
      assert.equal(after.startedAt, before[i].startedAt);
      await assertRetainedHistory(replicas[i].client, fixture);
    }
    passed("idempotent bootstrap and deploy without container restarts");
  });

  test("concurrent conflicting proposals across replicas produce only one signing root", async () => {
    const resolved = resolveNetwork({chainConfig: "hoodi", ...getNetworkGenesis("hoodi")});
    const config = createBeaconConfig(resolved.chainConfig, resolved.genesisValidatorsRoot);
    const base = ssz.phase0.BeaconBlockHeader.fromJson(
      (fixture.block.beacon_block as {block_header: unknown}).block_header
    );
    // An unused earlier slot avoids racing the wall clock and stays inside the eight-entry window.
    const slot = base.slot - 1;
    const fork = config.getForkInfo(slot);
    const hex = (value: Uint8Array): string => `0x${Buffer.from(value).toString("hex")}`;
    const proposal = (byte: number): SignRequest => {
      const header = {...base, slot, bodyRoot: new Uint8Array(32).fill(byte)};
      return {
        type: "BLOCK_V2",
        fork_info: {
          fork: {
            previous_version: hex(fork.prevVersion),
            current_version: hex(fork.version),
            epoch: String(Math.floor(slot / 32)),
          },
          genesis_validators_root: getNetworkGenesis("hoodi").genesisValidatorsRoot,
        },
        signingRoot: hex(
          ssz.phase0.SigningData.hashTreeRoot({
            objectRoot: ssz.phase0.BeaconBlockHeader.hashTreeRoot(header),
            domain: config.getDomain(slot, DOMAIN_BEACON_PROPOSER),
          })
        ),
        beacon_block: {
          version: config.getForkName(slot).toUpperCase(),
          block_header: ssz.phase0.BeaconBlockHeader.toJson(header),
        },
      };
    };
    const requests = [proposal(3), proposal(4), proposal(3)];
    const responses = await Promise.all(replicas.map((r, i) => r.client.request(route, {body: requests[i]})));
    const winners = responses.flatMap((r, i) => {
      assert([200, 412].includes(r.status ?? 0), `Unexpected race status ${r.status}`);
      if (r.status !== 200) return [];
      assertSignature(r, fixture, requests[i]);
      return [requests[i].signingRoot];
    });
    assert(winners.length > 0);
    assert.equal(new Set(winners).size, 1);
    const winner = requests.find((r) => r.signingRoot === winners[0]) as SignRequest;
    const loser = requests.find((r) => r.signingRoot !== winners[0]) as SignRequest;
    for (const {client} of replicas) {
      assertStatus(await client.request(route, {body: loser}), 412);
      assertSignature(await client.request(route, {body: winner}), fixture, winner);
    }
    evidence.conflictRace = {statuses: responses.map((r) => r.status), winningRoot: winner.signingRoot};
    passed("cross-replica conditional-write race permits one root only");
  });

  test("one or two stopped signers leave a working NLB target; all stopped cannot sign", async () => {
    const transitions = [];
    try {
      for (let i = 0; i < 3; i++) {
        const started = performance.now();
        await hostCommand(deployment.ids[i], "systemctl stop remote-signer-dynamodb");
        await waitForHealthy(deployment, deployment.ids.slice(i + 1));
        transitions.push({stopped: i + 1, detectionMs: performance.now() - started});
        if (i < 2) await nlbHistory();
        else {
          const client = createClient(fixture);
          try {
            const response = await client.request(route, {body: fixture.block}).catch(() => null);
            assert(response === null || response.status !== 200, "All stopped signers must not return a signature");
          } finally {
            client.close();
          }
        }
      }
    } finally {
      await Promise.all(deployment.ids.map((id) => hostCommand(id, "systemctl start remote-signer-dynamodb")));
    }
    await waitForHealthy(deployment, deployment.ids);
    for (const {client} of replicas) await assertRetainedHistory(client, fixture);
    evidence.stopTransitions = transitions;
    passed("NLB continues with two and one targets, fails closed with zero, and recovers");
  });

  test("loss of store connectivity fails closed for accepted and conflicting requests, then recovers", async () => {
    try {
      await hostCommand(deployment.ids[0], `set -eu\niptables -I OUTPUT 1 ${rule}`);
      assertStoreUnavailable(await replicas[0].client.request(route, {body: fixture.block}));
      assertStoreUnavailable(await replicas[0].client.request(route, {body: fixture.conflict}));
      await assertRetainedHistory(replicas[1].client, fixture);
      await assertRetainedHistory(replicas[2].client, fixture);
      for (const id of deployment.ids.slice(1)) await hostCommand(id, `set -eu\niptables -I OUTPUT 1 ${rule}`);
      const client = createClient(fixture);
      try {
        assertStoreUnavailable(await client.request(route, {body: fixture.block}));
      } finally {
        client.close();
      }
    } finally {
      await Promise.all(deployment.ids.map((id) => hostCommand(id, unblock)));
    }
    for (const {client} of replicas) await assertRetainedHistory(client, fixture);
    passed("one-node and all-node DynamoDB outage fails closed; unaffected peers and recovery work");
  });

  test("systemd replaces a crashed container without losing shared signing history", async () => {
    const id = deployment.ids[0];
    const old = JSON.parse(await hostCommand(id, OBSERVE_HA_HOST));
    await hostCommand(id, "docker kill --signal KILL remote-signer-dynamodb");
    let replacement;
    for (let i = 0; i < 30; i++) {
      try {
        const observed = JSON.parse(await hostCommand(id, OBSERVE_HA_HOST));
        if (observed.containerId !== old.containerId) {
          replacement = observed;
          break;
        }
      } catch {
        /* systemd may still be replacing the killed container */
      }
      await setTimeout(2000);
    }
    assert(replacement, "systemd did not replace the crashed signer");
    await assertRetainedHistory(replicas[0].client, fixture);
    await waitForHealthy(deployment, deployment.ids);
    evidence.crash = {oldContainer: old.containerId, newContainer: replacement.containerId};
    passed("SIGKILL recovery preserves history before retries");
  });

  test("a real EC2 reboot restores its signer with the same remote history", async () => {
    const id = deployment.ids[0];
    const old = JSON.parse(await hostCommand(id, OBSERVE_HA_HOST));
    await replicas[0].close();
    // Keep the closed entry safe for final cleanup if the reboot never recovers.
    replicas[0] = {client: replicas[0].client, close: async () => {}};
    await aws(["ec2", "reboot-instances", "--instance-ids", id]);
    logCloudEvent("reboot", "EC2 simulation host", id);
    // NLB detection is not instantaneous; clients need bounded retries during convergence.
    for (let attempt = 0; ; attempt++) {
      try {
        await nlbHistory();
        evidence.rebootClientRetries = attempt;
        break;
      } catch (error) {
        if (attempt === 5) throw error;
        await setTimeout(2000);
      }
    }
    let recovered;
    for (let i = 0; i < 30; i++) {
      try {
        const observed = JSON.parse(await hostCommand(id, OBSERVE_HA_HOST));
        if (observed.bootId !== old.bootId) {
          recovered = observed;
          break;
        }
      } catch {
        /* SSM and systemd are unavailable during a real host reboot */
      }
      await setTimeout(5000);
    }
    assert(recovered, "EC2 did not recover with a new boot identity");
    replicas[0] = await openReplica(id, fixture);
    await assertRetainedHistory(replicas[0].client, fixture);
    await waitForHealthy(deployment, deployment.ids);
    evidence.reboot = {instanceId: id, oldBootId: old.bootId, newBootId: recovered.bootId};
    passed("EC2 reboot recovery preserves history before retries");
  });

  test("real DynamoDB keeps reservations and signing history in separate tables", async () => {
    const scan = async (table: string) =>
      JSON.parse(
        await aws([
          "dynamodb",
          "scan",
          "--table-name",
          table,
          "--consistent-read",
          "--projection-expression",
          "pk,sk",
          "--max-items",
          "100",
        ])
      );
    const slashing = await scan(deployment.tables.slashing);
    const history = await scan(deployment.tables.history);
    assert(!slashing.NextToken && !history.NextToken, "Fresh test tables unexpectedly exceed the bounded audit");
    const keys = slashing.Items.map((item: {pk: {S: string}}) => item.pk.S);
    assert(keys.includes(`block/${fixture.pubkey}`));
    assert(keys.includes(`attestation/${fixture.pubkey}`));
    assert(history.Items.length > 0);
    assert(history.Items.every((item: {pk: {S: string}}) => item.pk.S === "history"));
    evidence.tables = {
      slashing: deployment.tables.slashing,
      history: deployment.tables.history,
      slashingItems: slashing.Items.length,
      historyItems: history.Items.length,
    };
    passed("DynamoDB reservation and history table separation");
  });
});
