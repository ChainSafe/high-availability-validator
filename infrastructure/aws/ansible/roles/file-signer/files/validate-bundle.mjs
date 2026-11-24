// Runs inside the pinned application image, with no network and no writable store.
import {loadBundles} from "/usr/app/packages/remote-signer/lib/bundle/index.js";

try {
  const config = await loadBundles({uris: ["/bundle.json"], tee: "none", hostTrusted: true});
  if (
    config.store.type !== "file" || config.store.dir !== "/data" ||
    !config.api.tls || !config.api.auth?.signing?.length
  ) {
    throw new Error("Invalid file test configuration");
  }
} catch {
  // Do not echo decrypted payloads, passwords, or parser errors.
  process.stderr.write("Bundle must use /data file storage, TLS and a signing bearer token.\n");
  process.exitCode = 1;
}
