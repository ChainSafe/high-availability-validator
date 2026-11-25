import {test} from "node:test";
import {assertRetainedHistory, createClient, readFixture} from "./utils.js";

test("live file signer retains slashing history after restart", {timeout: 45000}, async () => {
  const fixture = readFixture();
  const client = createClient(fixture);
  try {
    await assertRetainedHistory(client, fixture);
  } finally {
    client.close();
  }
});
