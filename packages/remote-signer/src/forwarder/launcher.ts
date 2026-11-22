import {ChildProcess, execFile, spawn} from "node:child_process";
import {promisify} from "node:util";

// How the forwarder starts the signer and learns that it stopped (05 "Forwarder launch").

export interface Launched {
  /** Resolves when the signer is gone, with the forwarder's exit code: 0 only for a clean stop */
  exited: Promise<number>;
  /** Ask the signer to stop. `exited` resolves when it has. */
  stop(): Promise<void>;
}

export interface Launcher {
  start(): Promise<Launched>;
}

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
      stop: async () => {
        child.kill("SIGTERM");
        await exited;
      },
    };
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

const nitroCli: NitroCli = async (args) => {
  const {stdout} = await execFileAsync("nitro-cli", args, {maxBuffer: 16 * 1024 * 1024});
  return stdout;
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
    const poll = async (): Promise<void> => {
      let running: boolean;
      try {
        running = isRunning(await this.cli(["describe-enclaves"]), enclaveId);
      } catch {
        // `nitro-cli` itself failed: the enclave's state is unknown, look again
        running = true;
      }
      if (done) return;
      // An enclave has no exit code. Gone without being asked to stop is a failure.
      if (!running) finish(1);
      else timer = setTimeout(() => void poll(), this.opts.pollMs ?? 2000);
    };
    void poll();

    return {
      exited,
      stop: async () => {
        try {
          await this.cli(["terminate-enclave", "--enclave-id", enclaveId]);
          finish(0);
        } catch (e) {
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
