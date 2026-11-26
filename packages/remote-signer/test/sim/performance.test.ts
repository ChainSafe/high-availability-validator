import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {createHistogram, performance} from "node:perf_hooks";
import {test} from "node:test";
import {assertSignature, createClient, readFixture, readReceipt, runtimeDirectory} from "./utils.js";

test("live signer performance: repeated protected block request", {
  skip: process.env.SIM_PERF !== "1",
  timeout: 360000,
}, async () => {
  const seconds = Number(process.env.SIM_SECONDS ?? 10);
  const concurrency = Number(process.env.SIM_CONCURRENCY ?? 4);
  assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300);
  assert(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 64);
  const fixture = readFixture();
  const receipt = readReceipt();
  const client = createClient(fixture, concurrency);
  const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
  const latency = createHistogram();
  const statuses: Record<string, number> = {};
  let successes = 0;
  let failures = 0;
  try {
    // Warm TLS connections and verify one signature on each connection before timing.
    await Promise.all(
      Array.from({length: concurrency}, async () => {
        assert.equal(assertSignature(await client.request(route, {body: fixture.block}), fixture), receipt.signature);
      })
    );
    const start = performance.now();
    const deadline = start + seconds * 1000;
    await Promise.all(
      Array.from({length: concurrency}, async () => {
        while (performance.now() < deadline) {
          const sent = performance.now();
          try {
            const response = await client.request(route, {body: fixture.block});
            const status = String(response.status);
            statuses[status] = (statuses[status] ?? 0) + 1;
            if (
              response.status === 200 &&
              (JSON.parse(response.data) as {signature?: string}).signature === receipt.signature
            )
              successes++;
            else failures++;
          } catch {
            statuses.transportOrDecodeError = (statuses.transportOrDecodeError ?? 0) + 1;
            failures++;
          } finally {
            latency.record(Math.max(1, Math.round((performance.now() - sent) * 1e6)));
          }
        }
      })
    );
    const elapsedSeconds = (performance.now() - start) / 1000;
    const metadataFile = path.join(runtimeDirectory(), "host-observation.json");
    const clusterFile = path.join(runtimeDirectory(), "ha-results.json");
    const cluster = fs.existsSync(clusterFile) ? JSON.parse(fs.readFileSync(clusterFile, "utf8")) : null;
    const timestamp = new Date().toISOString();
    const result = {
      timestamp,
      workload: "one validator, identical BLOCK_V2 retries; not fresh durable writes",
      loadModel: "closed loop, fixed concurrency, persistent TLS connections; client-observed latency",
      requestedSeconds: seconds,
      elapsedSeconds,
      concurrency,
      successes,
      failures,
      statuses,
      successfulRequestsPerSecond: successes / elapsedSeconds,
      latencyMs: {
        p50: latency.percentile(50) / 1e6,
        p95: latency.percentile(95) / 1e6,
        p99: latency.percentile(99) / 1e6,
        max: latency.max / 1e6,
      },
      host: fs.existsSync(metadataFile) ? (JSON.parse(fs.readFileSync(metadataFile, "utf8")) as unknown) : null,
      cluster: cluster
        ? {
            instances: cluster.instances,
            hosts: cluster.hosts,
            endpoint: cluster.endpoint,
            targetGroup: cluster.targetGroup,
          }
        : null,
      client: {platform: process.platform, architecture: process.arch, node: process.version},
      label: process.env.SIM_RUN_LABEL ?? "unlabelled",
    };
    const output = path.join(runtimeDirectory(), `performance-${timestamp.replaceAll(":", "-")}.json`);
    fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, {mode: 0o600, flag: "wx"});
    console.log(JSON.stringify(result));
    assert(successes > 0, "No successful requests");
    assert.equal(failures, 0, "Performance run had failures; inspect the recorded result");
  } finally {
    client.close();
  }
});
