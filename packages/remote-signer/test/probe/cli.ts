import {Argv} from "yargs";
import {hideBin} from "yargs/helpers";
import {registerCommandToYargs} from "@lodestar/utils";
import {getRemoteSignerCli} from "../../src/cli/cli.js";
import {TEES, Tee} from "../../src/cli/tee.js";
import {createEnclaveProbeCommand} from "./enclaveProbe.js";

/** Test executable: the normal commands plus the enclave diagnostic server. */
export function getProbeCli(argv: string[] = hideBin(process.argv), tees: readonly Tee[] = TEES): Argv {
  const cli = getRemoteSignerCli(argv, tees);
  registerCommandToYargs(cli, createEnclaveProbeCommand(tees));
  return cli;
}

export function runProbeCli(tees: readonly Tee[] = TEES): void {
  void getProbeCli(hideBin(process.argv), tees)
    .fail((msg, err) => {
      console.error(` ✖ ${err !== undefined ? err.message : msg || "Unknown error"}\n`);
      process.exit(1);
    })
    .parse();
}
