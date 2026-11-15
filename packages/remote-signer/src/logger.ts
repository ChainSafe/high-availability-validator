import {LogLevel} from "@lodestar/logger";
import {LoggerNode, LoggerNodeOpts, getNodeLogger} from "@lodestar/logger/node";

/**
 * The one logger of the process. Create it once at startup and pass the same
 * instance to every constructor (`SignerCore.init({logger})` hands it to all signer classes).
 */
export function createLogger(opts: Partial<LoggerNodeOpts> = {}): LoggerNode {
  return getNodeLogger({level: LogLevel.info, ...opts});
}
