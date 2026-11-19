// Diagnostic only. HTTPS offsets compare against this machine, not a UTC reference.
// NTS-KE validates reachability/negotiation; it does NOT verify an authenticated NTP time response.
// One request per endpoint, no credentials, no retries, no system clock changes.
import { randomUUID } from "node:crypto";
import { request } from "node:https";
import { connect } from "node:tls";

const timeoutMs = 5000;
const httpsUrls = [
  "https://www.cloudflare.com/",
  "https://www.google.com/generate_204",
  "https://www.ptb.de/",
  "https://sts.us-east-1.amazonaws.com/",
];
const ntsHosts = [
  "time.cloudflare.com",
  "ptbtime1.ptb.de",
  "nts.netnod.se",
  "bevtime1.metrologie.at",
  "a.st1.ntp.br",
  "nts.meta.com",
];

function probeHttps(address) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    url.searchParams.set("clock_probe", randomUUID());
    const wallStart = Date.now();
    const start = performance.now();
    const req = request(
      url,
      { family: 4, method: "HEAD", agent: false, headers: { "cache-control": "no-cache, no-store" } },
      (res) => {
        const elapsed = performance.now() - start;
        const dateMs = Date.parse(res.headers.date ?? "");
        resolve({
          host: url.hostname,
          status: res.statusCode,
          date: res.headers.date ?? null,
          age: res.headers.age ?? null,
          cacheControl: res.headers["cache-control"] ?? null,
          rttMs: elapsed,
          offsetFromLocalMidpointMs: Number.isFinite(dateMs) ? dateMs - (wallStart + elapsed / 2) : null,
          localWallChangeMs: Date.now() - wallStart - elapsed,
        });
        res.destroy();
        req.destroy();
      },
    );
    const timer = setTimeout(() => req.destroy(new Error("deadline")), timeoutMs);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end();
  });
}

function probeNtsKe(host) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const socket = connect({
      host,
      family: 4,
      port: 4460,
      servername: host,
      minVersion: "TLSv1.3",
      ALPNProtocols: ["ntske/1"],
    });
    const timer = setTimeout(() => socket.destroy(new Error("deadline")), timeoutMs);
    let bytes = Buffer.alloc(0);
    const summary = { host, protocol: null, aead: null, cookieCount: 0, ntpServer: host, ntpPort: 123 };
    socket.on("secureConnect", () => {
      if (!socket.authorized || socket.alpnProtocol !== "ntske/1")
        return socket.destroy(new Error("NTS TLS/ALPN failed"));
      // Critical Next Protocol = NTPv4, AEAD = AES-SIV-CMAC-256, End of Message.
      socket.write(Buffer.from("80010002000080040002000f80000000", "hex"));
    });
    socket.on("data", (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 65536) return socket.destroy(new Error("NTS-KE response too large"));
      while (bytes.length >= 4) {
        const type = bytes.readUInt16BE(0) & 0x7fff;
        const critical = (bytes.readUInt16BE(0) & 0x8000) !== 0;
        const length = bytes.readUInt16BE(2);
        if (bytes.length < 4 + length) return;
        const body = bytes.subarray(4, 4 + length);
        bytes = bytes.subarray(4 + length);
        if (type === 1 && length === 2) summary.protocol = body.readUInt16BE();
        else if (type === 4 && length === 2) summary.aead = body.readUInt16BE();
        else if (type === 5 && length > 0) summary.cookieCount++;
        else if (type === 6 && length > 0) summary.ntpServer = body.toString("ascii");
        else if (type === 7 && length === 2) summary.ntpPort = body.readUInt16BE();
        else if (type === 0 && length === 0 && critical) {
          if (summary.protocol !== 0 || summary.aead !== 15 || summary.cookieCount === 0) {
            return socket.destroy(new Error("Incomplete NTS-KE negotiation"));
          }
          resolve({ ...summary, tls: socket.getProtocol(), elapsedMs: performance.now() - start });
          socket.destroy();
          return;
        } else if (critical || type === 2 || type === 3)
          return socket.destroy(new Error(`Unexpected NTS-KE record ${type}`));
      }
    });
    socket.on("close", () => {
      clearTimeout(timer);
      reject(new Error("NTS-KE closed without completed negotiation"));
    });
    socket.on("error", reject);
  });
}

async function collect(inputs, probe) {
  return Promise.all(
    inputs.map(async (input) => {
      try {
        return { ok: true, ...(await probe(input)) };
      } catch (error) {
        return { ok: false, endpoint: input, error: error.message };
      }
    }),
  );
}

const [https, ntsKe] = await Promise.all([collect(httpsUrls, probeHttps), collect(ntsHosts, probeNtsKe)]);
process.stdout.write(
  `${JSON.stringify(
    {
      observedAtLocalUtc: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      addressFamily: "IPv4",
      scope: "HTTPS diagnostics and NTS-KE only; no authenticated NTP accuracy measurement",
      https,
      ntsKe,
    },
    null,
    2,
  )}\n`,
);
