import {LogLevel} from "@lodestar/logger";
import {CliCommand} from "@lodestar/utils";
import {
  EnclaveArgs,
  connectLog,
  enclaveOptions,
  onStopRequest,
  readLaunchConfig,
  redirectOutput,
} from "../../src/cli/cmds/enclave.js";
import {TEES, Tee, findTee} from "../../src/cli/tee.js";
import {createLogger} from "../../src/logger.js";
import {Served, serve} from "../../src/platform/serve.js";
import {createProbeServer} from "./probe.js";

/**
 * The test CLI's `enclave-probe`: what the probe image runs in the enclave, where the signer
 * image runs `enclave`. It starts the diagnostic server of `test/probe/probe.ts` on the API port.
 * No bundle, no keys, no signing. For testing a new enclave setup (enclave/README.md).
 * Built separately for the diagnostic image; not registered in the production CLI.
 */
export const createEnclaveProbeCommand = (
  tees: readonly Tee[] = TEES
): CliCommand<EnclaveArgs, Record<never, never>, Served> => ({
  command: "enclave-probe",
  // Not listed in --help: it is started through the hidden `start --probe`
  describe: false as unknown as string,
  options: {...enclaveOptions, tee: {...enclaveOptions.tee, choices: tees.map((tee) => tee.name)}},
  handler: async (args) => {
    const platform = await findTee(tees, args.tee).createPlatform();
    const log = await connectLog(platform);
    redirectOutput(log);
    // Same as the signer: exit when the forwarder asks, or when the forwarder is gone
    onStopRequest(log, () => process.exit(0));
    log.once("end", () => process.exit(1));
    log.once("close", () => process.exit(1));
    process.on("SIGTERM", () => process.exit(0));
    process.on("SIGINT", () => process.exit(0));

    try {
      const launch = await readLaunchConfig(platform, args.tee);
      const logger = createLogger({level: launch.logLevel as LogLevel});
      logger.warn("This is the probe image: diagnostics only, it is not a signer");
      const listener = await platform.listen(launch.api.port, "");
      const served = serve(createProbeServer({platform, logger}), listener);
      logger.info("Probe ready", {port: listener.port, tee: platform.name});
      return served;
    } catch (e) {
      console.error(` ✖ ${(e as Error).message}`);
      await new Promise<void>((resolve) => log.end(() => resolve()));
      throw e;
    }
  },
});
