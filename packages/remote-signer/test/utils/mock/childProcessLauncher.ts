import {ChildProcess, spawn} from "node:child_process";
import {Launched, Launcher} from "../../../src/forwarder/launcher.js";

/** A stuck signal handler must not keep the child alive indefinitely. */
const CHILD_TERMINATE_TIMEOUT_MS = 5000;

/** A launcher for tests: the signer is a child process, where on Nitro it is an enclave */
export class ChildProcessLauncher implements Launcher {
  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {}

  async start(): Promise<Launched> {
    // The child's log goes over the channel once it is connected; before that, and for a
    // crash, its own stdout and stderr are the only trace
    const child: ChildProcess = spawn(this.command, this.args, {
      env: this.env,
      stdio: ["ignore", "inherit", "inherit"],
    });
    const exited = new Promise<number>((resolve) => {
      child.once("error", () => resolve(1));
      // Killed by a signal: not a clean exit
      child.once("close", (code) => resolve(code ?? 1));
    });
    return {
      exited,
      stop: async (graceMs = 0) => {
        if (await waitForExit(exited, graceMs)) return;
        child.kill("SIGTERM");
        if (!(await waitForExit(exited, CHILD_TERMINATE_TIMEOUT_MS))) child.kill("SIGKILL");
        await exited;
      },
    };
  }
}

/** Unlike racing a bare delay, this leaves no timer behind when the process exits early. */
async function waitForExit(exited: Promise<number>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
