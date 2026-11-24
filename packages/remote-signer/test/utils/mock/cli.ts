import {runRemoteSignerCli} from "../../../src/cli/cli.js";
import {TEES} from "../../../src/cli/tee.js";
import {mockTee} from "./tee.js";

// The executable with `--tee mock` added, for the end-to-end tests. Run through a TypeScript
// loader: `node --import tsx cli.ts start --tee mock ...`. The shipped executable has no mock.

runRemoteSignerCli([...TEES, mockTee]);
