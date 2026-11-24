import {Logger} from "@lodestar/utils";
import {SignerConfig} from "../bundle/types.js";
import {LaunchConfig, SignerNode} from "../node/signerNode.js";
import {TeePlatform} from "../platform/interface.js";

export interface RunNodeOptions {
  launch: LaunchConfig;
  config: SignerConfig;
  logger: Logger;
  /** Default: by `launch.tee` */
  platform?: TeePlatform;
  /** Default: `process.exit`. The enclave entry point flushes its log stream first. */
  exit?: (code: number) => void;
}

/**
 * Boot the node and tie it to the process: SIGINT / SIGTERM stop it and exit 0, a fatal error
 * exits 1 (06 Lifecycle). There is no in-process restart; a supervisor restarts the process.
 */
export async function runNode(opts: RunNodeOptions): Promise<SignerNode> {
  const {logger} = opts;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  // Signal handlers go in before boot: the signer logs "ready" inside `init`, and a supervisor
  // may stop it the instant it sees that line. A signal with no handler kills the process with
  // no shutdown: history not flushed, the data directory still claimed.
  let node: SignerNode | undefined;
  let stopRequested: string | null = null;
  const stop = (running: SignerNode): void => {
    running.close().then(
      () => exit(0),
      (e: Error) => {
        logger.error("Shutdown failed", {}, e);
        exit(1);
      }
    );
  };
  const onSignal = (signal: string): void => {
    if (stopRequested !== null) return;
    stopRequested = signal;
    logger.info("Received signal", {signal});
    // During boot: finish booting, then stop. Nothing is half-written that way.
    if (node !== undefined) stop(node);
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  node = await SignerNode.init({
    launch: opts.launch,
    config: opts.config,
    logger,
    platform: opts.platform,
    // The node has already stopped itself; a supervisor must not see a clean exit
    onFatal: () => exit(1),
  });
  if (stopRequested !== null) stop(node);
  return node;
}
