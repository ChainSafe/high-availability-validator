import {Clock, NtsTimeSource, NtsTimeSourceOptions, QuorumClock, SystemClock, TimeSource} from "@lodestar/clock";
import {Logger} from "@lodestar/utils";
import {ClockPayload, TimeSourcePayload} from "../bundle/types.js";
import {TeePlatform} from "../platform/interface.js";

// The signer's clock (08 "Clock per platform"). A trusted host's clock is trusted. Anywhere
// else, and wherever the bundle names time sources, time is what a quorum of independent
// operators says over NTS, carried between polls by this machine's elapsed counter.

/**
 * Used when the bundle names none (08 "Time sources"). Part of the measured image: whoever
 * starts the signer cannot change them. One entry per organisation. Each says on its own page
 * that the service is open to the public; none is known to smear leap seconds.
 */
export const DEFAULT_TIME_SOURCES: readonly TimeSourcePayload[] = [
  // Physikalisch-Technische Bundesanstalt, Germany
  {operator: "ptb", host: "ptbtime1.ptb.de"},
  // Sweden. The key exchange names a different NTP address each time, always on port 4123.
  {operator: "netnod", host: "nts.netnod.se", ntpServers: ["*:4123"]},
  {operator: "cloudflare", host: "time.cloudflare.com"},
  // Bundesamt für Eich- und Vermessungswesen, Austria
  {operator: "bev", host: "bevtime1.metrologie.at"},
  {operator: "system76", host: "virginia.time.system76.com"},
  // Brazil. May block clients outside Brazil when short of capacity: then one silent source.
  {operator: "nic.br", host: "a.st1.ntp.br"},
];

/**
 * Bound on how far the elapsed counter's rate may be from real time, in parts per million.
 * A design allowance, not a measured property of any platform (08 "Linux and TEE requirements").
 */
const COUNTER_DRIFT_PPM = 500;
/**
 * Rounds tried before the signer gives up starting, and the pause between them. One lost
 * datagram must not cost a restart; an operator that is down for longer must not hold one up.
 */
const START_ATTEMPTS = 5;
const START_RETRY_MS = 2_000;
/** How often the clock's state is looked at, to log when it changes */
const WATCH_INTERVAL_MS = 10_000;

/** A time source with the lifecycle of `NtsTimeSource` */
export interface NodeTimeSource extends TimeSource {
  /** The key exchange: seconds, and outside the deadline of a sample */
  establish(): Promise<void>;
  /** Why it has no time, for the operator */
  status?(): {state: string; lastError: string | null};
  close(): void;
}

export interface NodeClock {
  clock: Clock;
  /** "system" or "quorum" */
  kind: string;
  /** Stops polling and closes every connection. The clock gives no time afterwards. */
  close(): Promise<void>;
}

export interface CreateClockOptions {
  /**
   * Every byte to and from a time source crosses it. Not trusted: NTS authenticates. Whether
   * its host is trusted decides if the host clock may be used.
   */
  platform: TeePlatform;
  /** The bundle's `clock`. Absent: the host clock on a trusted host, the default sources in a TEE. */
  config?: ClockPayload;
  logger: Logger;
  /** Test seam. Default: `NtsTimeSource`. */
  createTimeSource?: (options: NtsTimeSourceOptions) => NodeTimeSource;
  /** Test seam. Default: `performance.now`. */
  monotonicNowMs?: () => number;
  /** Test seam. Default 2000 ms. */
  startRetryMs?: number;
}

/**
 * Resolves with a clock that has time. Rejects, with nothing left running, when no quorum of
 * the time sources answers: the signer does not start without time (08).
 */
export async function createClock(opts: CreateClockOptions): Promise<NodeClock> {
  const {logger} = opts;
  if (opts.config === undefined && opts.platform.hostTrusted) {
    return {clock: new SystemClock(), kind: "system", close: async () => {}};
  }

  const configured = opts.config?.sources ?? DEFAULT_TIME_SOURCES;
  // Node: `performance.now()` is monotonic and not moved by changes to the system clock. Its
  // rate and what it does while the machine is paused are the platform's (08, not qualified).
  const monotonicNowMs = opts.monotonicNowMs ?? (() => performance.now());
  const createTimeSource = opts.createTimeSource ?? ((options) => new NtsTimeSource(options));
  if (!opts.platform.hostTrusted) {
    logger.warn("The elapsed counter of this platform is not qualified: time accuracy is not established", {
      tee: opts.platform.name,
      assumedDriftPpm: COUNTER_DRIFT_PPM,
    });
  }

  const sources = configured.map((source) =>
    createTimeSource({
      operatorId: source.operator,
      host: source.host,
      port: source.port,
      allowedNtpServers: source.ntpServers,
      tls: source.ca === undefined ? undefined : {ca: source.ca},
      transport: opts.platform,
      monotonicNowMs,
      maxDriftPpm: COUNTER_DRIFT_PPM,
    })
  );
  const closeSources = (): void => {
    for (const source of sources) source.close();
  };

  let clock: QuorumClock;
  try {
    clock = new QuorumClock({sources, monotonicNowMs, maxDriftPpm: COUNTER_DRIFT_PPM});
  } catch (e) {
    closeSources();
    throw e;
  }

  // One slow or absent operator must not hold the others: the quorum decides what is enough
  const unreachable = new Map<string, string>();
  await Promise.all(
    sources.map((source, i) =>
      source.establish().catch((e: Error) => {
        unreachable.set(configured[i].operator, e.message);
        logger.warn("Time source did not answer the key exchange", {operator: configured[i].operator}, e);
      })
    )
  );
  // Per operator, what went wrong. Most often a firewall: TCP 4460 and UDP 123 (firewall-settings).
  // The first reason is the telling one: later rounds only meet the source's own retry delay.
  const reasons = new Map<string, string>();
  const describe = (): string[] =>
    sources.map((source, i) => {
      const {operator} = configured[i];
      const status = source.status?.();
      const error = unreachable.get(operator) ?? status?.lastError ?? null;
      if (error === null) {
        reasons.delete(operator);
        return `${operator}: ${status?.state === "associated" ? "answered" : (status?.state ?? "no time")}`;
      }
      if (!reasons.has(operator)) reasons.set(operator, error);
      return `${operator}: ${reasons.get(operator)}`;
    });
  for (let attempt = 1; ; attempt++) {
    try {
      await clock.start();
      break;
    } catch (e) {
      const detail = describe();
      if (attempt < START_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, opts.startRetryMs ?? START_RETRY_MS));
        continue;
      }
      await clock.close();
      closeSources();
      throw new Error(
        `No time from a quorum of ${sources.length} time sources: ${(e as Error).message} (${detail.join("; ")})`
      );
    }
  }

  const status = clock.status();
  logger.info("Clock ready", {
    sources: sources.length,
    operators: status.eligibleOperators.join(","),
    radiusMs: status.interval === null ? "" : (status.interval.latestMs - status.interval.earliestMs) / 2,
  });

  // Reads never fail loudly on their own: a refused signature says "time unavailable". This
  // says when it began, why, and when it ended.
  let ready = true;
  const watch = setInterval(() => {
    const now = clock.status();
    if ((now.state === "ready") === ready) return;
    ready = now.state === "ready";
    if (ready) logger.info("Clock has time again", {operators: now.eligibleOperators.join(",")});
    else logger.error("Clock has no time: signing is refused", {state: now.state, reason: now.lastError ?? ""});
  }, WATCH_INTERVAL_MS);
  watch.unref();

  return {
    clock,
    kind: "quorum",
    close: async () => {
      clearInterval(watch);
      await clock.close();
      closeSources();
    },
  };
}
