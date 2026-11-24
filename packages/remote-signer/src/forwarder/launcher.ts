import {ChildProcess, execFile, spawn} from "node:child_process";
import {promisify} from "node:util";

// How the forwarder starts the signer and learns that it stopped (05 "Forwarder launch").

export interface Launched {
  /** Resolves when the signer is gone, with the forwarder's exit code: 0 only for a clean stop */
  exited: Promise<number>;
  /**
   * Make the signer stop. It was already asked (`STOP_REQUEST`) and gets `graceMs` to go by
   * itself; after that it is ended from outside. `exited` resolves when it is gone.
   */
  stop(graceMs?: number): Promise<void>;
}

export interface Launcher {
  start(): Promise<Launched>;
}

/** A stuck signal handler must not keep the child alive indefinitely. */
const CHILD_TERMINATE_TIMEOUT_MS = 5000;

/** `mock`: the signer is `remote-signer enclave` as a child process */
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

export interface NitroLaunchOptions {
  eifPath: string;
  cid: number;
  memoryMib: number;
  cpuCount: number;
  /** Default 2000 */
  pollMs?: number;
}

/** Runs `nitro-cli` with arguments and returns its stdout. Replaced in tests. */
export type NitroCli = (args: string[]) => Promise<string>;

const execFileAsync = promisify(execFile);
/** How often a stopping enclave is looked at */
const STOP_POLL_MS = 250;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const nitroCli: NitroCli = async (args) => {
  try {
    const {stdout} = await execFileAsync("nitro-cli", args, {maxBuffer: 16 * 1024 * 1024});
    return stdout;
  } catch (e) {
    const error = e as NodeJS.ErrnoException & {stderr?: string};
    if (error.code === "ENOENT") throw new Error("nitro-cli is not installed or not on the PATH");
    // nitro-cli explains itself on stderr; without it only "Command failed" is left
    const detail = (error.stderr ?? "").trim().split("\n").slice(-20).join("\n");
    throw new Error(`nitro-cli ${args[0]} failed${detail === "" ? `: ${error.message}` : `:\n${detail}`}`);
  }
};

/**
 * `nitro`: the signer is an enclave started with `nitro-cli` (05a "Parent instance").
 * Never passes `--debug-mode` or `--attach-console`: both zero the PCRs, and key release fails.
 */
export class NitroLauncher implements Launcher {
  constructor(
    private readonly opts: NitroLaunchOptions,
    private readonly cli: NitroCli = nitroCli
  ) {}

  async start(): Promise<Launched> {
    const {eifPath, cid, memoryMib, cpuCount} = this.opts;
    const output = await this.cli([
      "run-enclave",
      "--eif-path",
      eifPath,
      "--cpu-count",
      String(cpuCount),
      "--memory",
      String(memoryMib),
      "--enclave-cid",
      String(cid),
    ]);
    const enclaveId = parseEnclaveId(output);

    let done = false;
    let stopRequested = false;
    let timer: NodeJS.Timeout | undefined;
    let resolveExit: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const finish = (code: number): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolveExit(code);
    };
    const check = async (): Promise<void> => {
      let running: boolean;
      try {
        running = isRunning(await this.cli(["describe-enclaves"]), enclaveId);
      } catch {
        // `nitro-cli` itself failed: the enclave's state is unknown, look again
        running = true;
      }
      // An enclave has no exit code. Gone without being asked to stop is a failure.
      if (!running) finish(stopRequested ? 0 : 1);
    };
    const poll = async (): Promise<void> => {
      await check();
      if (!done) timer = setTimeout(() => void poll(), this.opts.pollMs ?? 2000);
    };
    void poll();

    return {
      exited,
      stop: async (graceMs = 0) => {
        stopRequested = true;
        // The enclave ends when the signer process exits: `init` reboots (05a "Parent instance")
        const deadline = Date.now() + graceMs;
        while (!done && Date.now() < deadline) {
          await delay(Math.min(STOP_POLL_MS, this.opts.pollMs ?? STOP_POLL_MS));
          if (!done) await check();
        }
        if (done) return;
        try {
          await this.cli(["terminate-enclave", "--enclave-id", enclaveId]);
          finish(0);
        } catch (e) {
          // It may have ended by itself since the last look: then there was nothing to terminate
          if (!done) await check();
          if (done) return;
          finish(1);
          throw e;
        }
      },
    };
  }
}

/** `run-enclave` prints progress lines, then one JSON object with `EnclaveID` */
export function parseEnclaveId(output: string): string {
  const start = output.search(/^\{/m);
  if (start === -1) throw new Error("nitro-cli run-enclave printed no description of the enclave");
  const description = JSON.parse(output.slice(start)) as {EnclaveID?: unknown};
  if (typeof description.EnclaveID !== "string" || description.EnclaveID === "") {
    throw new Error("nitro-cli run-enclave printed no EnclaveID");
  }
  return description.EnclaveID;
}

/** `describe-enclaves` prints a JSON array; an enclave being torn down has `State` `TERMINATING` */
export function isRunning(output: string, enclaveId: string): boolean {
  const enclaves = JSON.parse(output) as {EnclaveID?: unknown; State?: unknown}[];
  if (!Array.isArray(enclaves)) throw new Error("nitro-cli describe-enclaves did not print a list");
  return enclaves.some((enclave) => enclave.EnclaveID === enclaveId && enclave.State === "RUNNING");
}
