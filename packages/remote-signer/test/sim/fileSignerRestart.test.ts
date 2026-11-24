import assert from "node:assert/strict";
import {test} from "node:test";
import {assertSignature, assertStatus, createClient, readFixture, readReceipt} from "./utils.js";

test("live file signer retains slashing history after restart", {timeout: 45000}, async () => {
  const fixture = readFixture();
  const receipt = readReceipt();
  const client = createClient(fixture);
  try {
    const route = `/api/v1/eth2/sign/${fixture.pubkey}`;
    // Retry first would recreate a lost reservation and conceal a broken persistence setup.
    assertStatus(await client.request(route, {body: fixture.conflict}), 412);
    assert.equal(assertSignature(await client.request(route, {body: fixture.block}), fixture), receipt.signature);
  } finally {
    client.close();
  }
});
