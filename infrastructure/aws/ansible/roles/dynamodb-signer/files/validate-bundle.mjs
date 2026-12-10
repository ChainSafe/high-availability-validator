// Runs inside the pinned application image, with no network and no writable store.
import {loadBundles} from "/usr/app/packages/remote-signer/lib/bundle/index.js";

try {
  const config = await loadBundles({uris: ["/bundle.json"], tee: "none", hostTrusted: true});
  if (
    config.store.type !== "dynamodb" || !process.argv[4] || config.store.region !== process.argv[4] ||
    config.store.slashingTable !== process.argv[2] || config.store.historyTable !== process.argv[3] ||
    config.store.endpoint !== undefined || config.store.ca !== undefined ||
    !config.api.tls || !config.api.auth?.signing?.length
  ) {
    throw new Error("Invalid DynamoDB test configuration");
  }
} catch {
  // Do not echo decrypted payloads, passwords, or parser errors.
  process.stderr.write("Bundle must use the approved regional tables, TLS and a signing bearer token.\n");
  process.exitCode = 1;
}
