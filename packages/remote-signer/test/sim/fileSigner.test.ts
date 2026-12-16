import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {after, describe, test} from "node:test";
import {rootCertificates} from "node:tls";
import {additionalDuties, assertSignature, assertStatus, createClient, readFixture, runtimeDirectory} from "./utils.js";

describe("live signer API", {concurrency: false, timeout: 120000}, () => {
  const fixture = readFixture();
  const client = createClient(fixture);
  const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
  after(() => client.close());

  test("serves readiness and public health over verified TLS", async () => {
    assertStatus(await client.request("/upcheck", {bearer: null}), 200);
    assertStatus(await client.request("/healthcheck", {bearer: null}), 200);
  });
  test("rejects an untrusted CA and the wrong certificate hostname", async () => {
    await assert.rejects(client.request("/upcheck", {bearer: null, ca: rootCertificates.join("\n")}));
    await assert.rejects(client.request("/upcheck", {bearer: null, servername: "wrong.invalid"}), {
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    });
  });
  test("does not serve the API over plaintext HTTP", async () => {
    const url = new URL("/upcheck", fixture.endpoint);
    // URL normalizes HTTPS port 443 to an empty string. Preserve that listener when changing protocol.
    const port = url.port || "443";
    url.protocol = "http:";
    url.port = port;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.setTimeout(5000, () => req.destroy(new Error("Plaintext probe timed out")));
      req.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNRESET") resolve(undefined);
        else reject(error);
      });
    });
    assert.notEqual(status, 200);
  });
  test("protects listing and signing from missing and incorrect tokens", async () => {
    for (const bearer of [null, randomBytes(32).toString("base64url")]) {
      assertStatus(await client.request("/api/v1/eth2/publicKeys", {bearer}), 401);
      assertStatus(await client.request(route, {body: fixture.block, bearer}), 401);
    }
  });
  test("lists exactly the disposable fixture key", async () => {
    const response = await client.request("/api/v1/eth2/publicKeys");
    assertStatus(response, 200);
    assert.deepEqual(JSON.parse(response.data), [fixture.pubkey]);
  });
  test("rejects malformed messages, unknown keys and a forged signing root", async () => {
    assertStatus(await client.request(route, {body: {type: "INVALID"}}), 400);
    assertStatus(await client.request(`/api/v1/eth2/sign/0x${"aa".repeat(48)}`, {body: fixture.block}), 404);
    assertStatus(await client.request(route, {body: {...fixture.block, signingRoot: `0x${"00".repeat(32)}`}}), 400);
  });
  test("does not grant voluntary-exit authority to the signing token", async () => {
    assertStatus(
      await client.request(route, {
        body: {
          type: "VOLUNTARY_EXIT",
          fork_info: fixture.block.fork_info,
          voluntary_exit: {epoch: "0", validator_index: "0"},
        },
      }),
      403
    );
  });
  test("signs a block, verifies BLS, permits identical retries and refuses a conflict", async () => {
    const signature = assertSignature(await client.request(route, {body: fixture.block}), fixture);
    assert.equal(assertSignature(await client.request(route, {body: fixture.block}), fixture), signature);
    assertStatus(await client.request(route, {body: fixture.conflict}), 412);
    const receipt = path.join(runtimeDirectory(), "receipt.json");
    const expected = {pubkey: fixture.pubkey, signingRoot: fixture.block.signingRoot, signature};
    if (fs.existsSync(receipt)) assert.deepEqual(JSON.parse(fs.readFileSync(receipt, "utf8")), expected);
    else fs.writeFileSync(receipt, JSON.stringify(expected), {mode: 0o600, flag: "wx"});
  });
  test("signs attestations and RANDAO, refuses double and surround votes", async () => {
    const duties = additionalDuties(fixture);
    assertSignature(await client.request(route, {body: duties.randao}), fixture, duties.randao);
    const signature = assertSignature(
      await client.request(route, {body: duties.attestation}),
      fixture,
      duties.attestation
    );
    assert.equal(
      assertSignature(await client.request(route, {body: duties.attestation}), fixture, duties.attestation),
      signature
    );
    assertStatus(await client.request(route, {body: duties.doubleVote}), 412);
    assertStatus(await client.request(route, {body: duties.surround}), 412);
    const receipt = path.join(runtimeDirectory(), "attestation-receipt.json");
    const expected = {pubkey: fixture.pubkey, signingRoot: duties.attestation.signingRoot, signature};
    if (fs.existsSync(receipt)) assert.deepEqual(JSON.parse(fs.readFileSync(receipt, "utf8")), expected);
    else fs.writeFileSync(receipt, JSON.stringify(expected), {mode: 0o600, flag: "wx"});
  });
});
