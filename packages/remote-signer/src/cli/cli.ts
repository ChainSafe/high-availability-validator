// Must not use `* as yargs`, see https://github.com/yargs/yargs/issues/1131
import yargs, {Argv} from "yargs";
import {hideBin} from "yargs/helpers";
import {registerCommandToYargs} from "@lodestar/utils";
import {bundle} from "./cmds/bundle.js";
import {dynamodb} from "./cmds/dynamodb.js";
import {createEnclaveCommand} from "./cmds/enclave.js";
import {createEnclaveProbeCommand} from "./cmds/enclaveProbe.js";
import {createStartCommand} from "./cmds/start.js";
import {TEES, Tee} from "./tee.js";

/** Factory shared by the executable and the tests. `tees`: the platforms `--tee` accepts besides `none`. */
export function getRemoteSignerCli(argv: string[] = hideBin(process.argv), tees: readonly Tee[] = TEES): Argv {
  const cmds = [
    createStartCommand(tees),
    bundle,
    dynamodb,
    createEnclaveCommand(tees),
    createEnclaveProbeCommand(tees),
  ];
  const cli = yargs(argv)
    .parserConfiguration({
      // As of yargs v16.1.0 dot-notation breaks strictOptions()
      "dot-notation": false,
    })
    .scriptName("remote-signer")
    .demandCommand(1)
    .showHelpOnFail(false)
    .usage("High availability Ethereum remote signer, by ChainSafe Systems")
    .alias("h", "help")
    .alias("v", "version")
    .recommendCommands();

  for (const cmd of cmds) registerCommandToYargs(cli, cmd);
  return cli.recommendCommands().strict();
}

/** Parse the process's arguments and run the command. Errors print one line and exit 1. */
export function runRemoteSignerCli(tees: readonly Tee[] = TEES): void {
  void getRemoteSignerCli(hideBin(process.argv), tees)
    .fail((msg, err) => {
      // No stack traces for the operator; errors here never carry secrets
      console.error(` ✖ ${err !== undefined ? err.message : msg || "Unknown error"}\n`);
      process.exit(1);
    })
    .parse();
}
