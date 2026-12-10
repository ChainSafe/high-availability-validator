// Runs under the built guest kernel, with each official Node runtime's own libc.
import assert from "node:assert/strict";
import {generateKeyPairSync, pbkdf2, randomBytes, sign, verify} from "node:crypto";
import {once} from "node:events";
import {readFile, writeFile} from "node:fs/promises";
import {arch, release} from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {connect, createServer} from "node:tls";
import {promisify} from "node:util";
import {Worker} from "node:worker_threads";

const deadline = setTimeout(() => {
  console.error("NODE_TIMEOUT");
  process.exit(1);
}, 120_000);

try {
  assert.equal(process.versions.node.split(".")[0], process.argv[2]);
  assert.match(release(), /^6\.12\./);
  const glibc = process.report.getReport().header.glibcVersionRuntime;
  assert.ok(glibc, "test requires the glibc runtime");
  console.log(`RUNTIME node=${process.version} kernel=${release()} arch=${arch()} glibc=${glibc}`);

  const bytes = randomBytes(32);
  assert.equal(bytes.length, 32);
  assert.ok(bytes.some((byte) => byte !== 0));
  const key = await promisify(pbkdf2)(bytes, "nitro-test", 1000, 32, "sha256");
  assert.equal(key.length, 32);
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  assert.ok(verify(null, bytes, publicKey, sign(null, bytes, privateKey)));

  const shared = new BigInt64Array(new SharedArrayBuffer(8));
  assert.equal(Atomics.add(shared, 0, 41n), 0n);
  const worker = new Worker(
    'const {workerData} = require("node:worker_threads"); Atomics.add(new BigInt64Array(workerData), 0, 1n);',
    {eval: true, workerData: shared.buffer}
  );
  const [status] = await once(worker, "exit");
  assert.equal(status, 0);
  assert.equal(Atomics.load(shared, 0), 42n);

  // A module exporting a function returning 42 exercises WASM compilation/execution.
  const wasm = await WebAssembly.instantiate(
    Uint8Array.from([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127,
      3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11,
    ])
  );
  assert.equal(wasm.instance.exports.f(), 42);

  await writeFile("/tmp/probe", bytes);
  assert.deepEqual(await readFile("/tmp/probe"), bytes);
  const start = process.hrtime.bigint();
  await delay(20);
  assert.ok(process.hrtime.bigint() > start);

  // TLS over a Unix socket exercises the interface used by the native vsock bridge.
  const cert = await readFile("/cert.pem");
  const server = createServer({cert, key: await readFile("/key.pem")}, (socket) => socket.pipe(socket));
  server.on("tlsClientError", (error) => { throw error; });
  server.listen("/tmp/tls.sock");
  await once(server, "listening");
  const client = connect({path: "/tmp/tls.sock", ca: cert, servername: "localhost"});
  await once(client, "secureConnect");
  assert.ok(client.authorized);
  const received = [];
  client.on("data", (chunk) => received.push(chunk));
  client.end(bytes);
  await once(client, "close");
  assert.deepEqual(Buffer.concat(received), bytes);
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  console.log(`NODE_OK ${process.versions.node}`);
} finally {
  clearTimeout(deadline);
}
