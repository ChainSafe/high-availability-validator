// Must not use `* as yargs`, see https://github.com/yargs/yargs/issues/1131
import yargs, {Argv} from "yargs";
import {hideBin} from "yargs/helpers";
import {registerCommandToYargs} from "@lodestar/utils";
import {bundle} from "./cmds/bundle.js";
import {enclave} from "./cmds/enclave.js";
import {enclaveProbe} from "./cmds/enclaveProbe.js";
import {postgres} from "./cmds/postgres.js";
import {start} from "./cmds/start.js";

export const cmds = [start, bundle, postgres, enclave, enclaveProbe];

/** Factory shared by the executable and the tests */
export function getRemoteSignerCli(argv: string[] = hideBin(process.argv)): Argv {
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
