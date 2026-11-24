import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Tee} from "../../../src/cli/tee.js";
import {ChildProcessLauncher} from "./childProcessLauncher.js";
import {createMockPlatform} from "./platform.js";
import {UnixChannel} from "./unixChannel.js";

/** Tells the child process where the forwarder's sockets are */
const MOCK_DIR_ENV = "REMOTE_SIGNER_MOCK_DIR";

/**
 * `--tee mock`, for tests only: the forwarder starts the signer as a child process of the same
 * entry point (`cli.ts` in this directory) and talks to it over unix sockets. Everything
 * between the two is the code that runs on Nitro.
 */
export const mockTee: Tee = {
  name: "mock",
  launch: async (args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "remote-signer-mock-"));
    return {
      channel: new UnixChannel(dir, "forwarder"),
      // The same Node.js flags and script as this process: it was started through a TypeScript loader
      launcher: new ChildProcessLauncher(
        process.execPath,
        [...process.execArgv, process.argv[1], args.probe === true ? "enclave-probe" : "enclave", "--tee", "mock"],
        {...process.env, [MOCK_DIR_ENV]: dir}
      ),
      cleanup: () => fs.rmSync(dir, {recursive: true, force: true}),
    };
  },
  createPlatform: async () => {
    const dir = process.env[MOCK_DIR_ENV];
    if (dir === undefined) throw new Error(`--tee mock is started by its forwarder: ${MOCK_DIR_ENV} is not set`);
    return createMockPlatform(dir);
  },
};
