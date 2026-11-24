// Live probe of the NTS adapter against public operators. Not part of any test suite: it
// talks to the internet. Build the package first, then run:
//
//   pnpm --filter @lodestar/clock build
//   node packages/clock/test/scripts/ntsLiveProbe.mjs [host ...]
//
// It measures this machine and this network path only. The counter is `performance.now()` on
// a development host, with an assumed 500 ppm bound: the radius it prints is conditional on
// that and on each operator's own stated error, and says nothing about a TEE.

import {performance} from "node:perf_hooks";
import {NodeNtsTransport, NtsTimeSource, QuorumClock, ntsKeyExchange} from "../../lib/index.js";

// Candidate catalog of specs/remote-signer/08-clock.md, one host per operator
const CANDIDATES = [
  ["ptb", "ptbtime1.ptb.de"],
  ["bev", "bevtime1.metrologie.at"],
  ["netnod", "nts.netnod.se"],
  ["cloudflare", "time.cloudflare.com"],
  ["nic.br", "a.st1.ntp.br"],
  ["meta", "nts.meta.com"],
];
const DRIFT_PPM = 500;
const SAMPLES = 2;

const hosts = process.argv.slice(2);
const operators = hosts.length > 0 ? hosts.map((host) => [host, host]) : CANDIDATES;
const monotonicNowMs = () => performance.now();

/** Records when each datagram left and arrived, to report the round trip */
function timedTransport(inner, log) {
  return {
    dial: (host, port) => inner.dial(host, port),
    dialDatagram: async (host, port) => {
      const socket = await inner.dialDatagram(host, port);
      const exchange = {sentMs: null, receivedMs: null, replyBytes: null, requestBytes: null};
      log.push(exchange);
      const wrapper = {
        send: (data) => {
          exchange.sentMs = performance.now();
          exchange.requestBytes = data.length;
          socket.send(data);
        },
        onMessage: () => {},
        onClose: () => {},
        close: () => socket.close(),
      };
      socket.onMessage = (data) => {
        if (exchange.receivedMs === null) {
          exchange.receivedMs = performance.now();
          exchange.replyBytes = data.length;
        }
        wrapper.onMessage(data);
      };
      socket.onClose = (error) => wrapper.onClose(error);
      return wrapper;
    },
  };
}

async function probe([operatorId, host]) {
  const result = {operatorId, host, keyExchange: null, samples: [], error: null};
  const log = [];
  const transport = timedTransport(new NodeNtsTransport({family: 4}), log);
  let source;
  try {
    // First run: only to learn which NTP server the operator names
    const started = performance.now();
    const association = await ntsKeyExchange(
      {host, port: 4460, transport, timeoutMs: 15_000},
      new AbortController().signal
    );
    const server = `${association.ntpHost}:${association.ntpPort}`;
    result.keyExchange = {
      durationMs: Math.round(performance.now() - started),
      ntpServer: server,
      cookies: association.cookies.length,
      cookieBytes: association.cookies[0].length,
      certificateNotAfter: new Date(association.certificateNotAfterMs).toISOString(),
    };
    source = new NtsTimeSource({
      operatorId,
      host,
      transport,
      monotonicNowMs,
      maxDriftPpm: DRIFT_PPM,
      allowedNtpServers: [`*:${association.ntpPort}`],
      minPollIntervalMs: 2_000,
    });
    await source.establish();
    for (let i = 0; i < SAMPLES; i++) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 2_100));
      const before = log.length;
      try {
        const sample = await source.sample(AbortSignal.timeout(2_000));
        const exchange = log[before];
        const ageMs = performance.now() - sample.monotonicMs;
        result.samples.push({
          ok: true,
          roundTripMs: exchange ? Math.round((exchange.receivedMs - exchange.sentMs) * 10) / 10 : null,
          requestBytes: exchange?.requestBytes ?? null,
          replyBytes: exchange?.replyBytes ?? null,
          radiusMs: (sample.latestMs - sample.earliestMs) / 2,
          // This host's clock against the sample's midpoint; the host is not a reference
          hostClockOffsetMs: Math.round(Date.now() - ageMs - (sample.earliestMs + sample.latestMs) / 2),
        });
      } catch (e) {
        result.samples.push({ok: false, error: e.message});
      }
    }
    result.status = source.status();
    result.keyExchange.ntpServerOfSecondRun = result.status.ntpServer;
  } catch (e) {
    result.error = e.message;
  } finally {
    source?.close();
  }
  return result;
}

const startedAt = new Date().toISOString();
const results = await Promise.all(operators.map(probe));

// The same operators through QuorumClock, as an application would use them
let quorum;
{
  const usable = results.filter((result) => result.keyExchange !== null);
  const transport = new NodeNtsTransport({family: 4});
  const sources = usable.map(
    (result) =>
      new NtsTimeSource({
        operatorId: result.operatorId,
        host: result.host,
        transport,
        monotonicNowMs,
        maxDriftPpm: DRIFT_PPM,
        // Netnod names another address at each key exchange
        allowedNtpServers: [`*:${result.keyExchange.ntpServer.split(":").at(-1)}`],
      })
  );
  // RFC 8915 4.2 politeness is per client instance; these are new instances, one run each
  const established = await Promise.allSettled(sources.map((source) => source.establish()));
  let clock;
  try {
    clock = new QuorumClock({sources, monotonicNowMs, maxDriftPpm: DRIFT_PPM});
    await clock.start();
    const interval = clock.nowIntervalMs();
    quorum = {
      ok: true,
      radiusMs: (interval.latestMs - interval.earliestMs) / 2,
      hostClockOffsetMs: Math.round(Date.now() - (interval.earliestMs + interval.latestMs) / 2),
      eligibleOperators: clock.status().eligibleOperators,
    };
  } catch (e) {
    quorum = {
      ok: false,
      error: e.message,
      established: established.map((outcome, index) => ({
        operatorId: usable[index].operatorId,
        ok: outcome.status === "fulfilled",
      })),
      sources: sources.map((source) => ({operatorId: source.operatorId, lastError: source.status().lastError})),
    };
  } finally {
    await clock?.close();
    for (const source of sources) source.close();
  }
}

console.log(
  JSON.stringify(
    {
      startedAt,
      node: process.version,
      openssl: process.versions.openssl,
      platform: `${process.platform}/${process.arch}`,
      addressFamily: 4,
      assumedDriftPpm: DRIFT_PPM,
      results,
      quorum,
    },
    null,
    2
  )
);
