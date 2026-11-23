import {LogLevel} from "@lodestar/logger";
import {CliCommand} from "@lodestar/utils";
import {createLogger} from "../../logger.js";
import {Served, serve} from "../../platform/serve.js";
import {createProbeServer} from "../../probe/probe.js";
import {
  EnclaveArgs,
  connectLog,
  createForwardedPlatform,
  enclaveOptions,
  onStopRequest,
  readLaunchConfig,
  redirectOutput,
} from "./enclave.js";

/**
 * Entry point of the probe image (05a "Hardware probe"): where a signer image runs `enclave`,
 * this one answers diagnostic requests on the API port. It reads no bundle, holds no key and
 * signs nothing. Which of the two an image runs is part of its measurement.
 */
export const enclaveProbe: CliCommand<EnclaveArgs, Record<never, never>, Served> = {
  command: "enclave-probe",
  // Hidden, as `enclave` is
  describe: false as unknown as string,
  options: enclaveOptions,
  handler: async (args) => {
    const platform = await createForwardedPlatform(args);
    const log = await connectLog(platform);
    redirectOutput(log);
    // As the signer: stop when asked, and without its forwarder nobody can reach it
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
};
