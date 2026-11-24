import childProcess from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import {describe, expect, it, vi} from "vitest";
import {NitroCli, NitroLauncher, isRunning, parseEnclaveId} from "../../../src/forwarder/launcher.js";
import {ChildProcessLauncher} from "../../utils/mock/childProcessLauncher.js";

const ENCLAVE_ID = "i-abc12345def67890a-enc9876abcd543210ef12";
// As printed by nitro-cli (AWS Nitro Enclaves user guide, `nitro-cli run-enclave`)
const RUN_OUTPUT = `Start allocating memory...
Started enclave with enclave-cid: 16, memory: 2048 MiB, cpu-ids: [1, 3]
{
    "EnclaveName": "signer",
    "EnclaveID": "${ENCLAVE_ID}",
    "ProcessID": 12345,
    "EnclaveCID": 16,
    "NumberOfCPUs": 2,
    "CPUIDs": [
        1,
        3
    ],
    "MemoryMiB": 2048
}
`;
const describeOutput = (state: string, id = ENCLAVE_ID): string =>
  JSON.stringify([{EnclaveName: "signer", EnclaveID: id, EnclaveCID: 16, State: state, Flags: "NONE"}]);

const launchOptions = {eifPath: "/opt/signer.eif", cid: 16, memoryMib: 2048, cpuCount: 2, pollMs: 5};

describe("NitroLauncher", () => {
  it("reads the enclave ID from run-enclave's output", () => {
    expect(parseEnclaveId(RUN_OUTPUT)).toBe(ENCLAVE_ID);
    expect(() => parseEnclaveId("Start allocating memory...\n")).toThrow("no description");
    expect(() => parseEnclaveId('{"EnclaveName": "signer"}')).toThrow("no EnclaveID");
  });

  it("treats only a RUNNING enclave with its ID as running", () => {
    expect(isRunning(describeOutput("RUNNING"), ENCLAVE_ID)).toBe(true);
    expect(isRunning(describeOutput("TERMINATING"), ENCLAVE_ID)).toBe(false);
    expect(isRunning(describeOutput("RUNNING", "i-other-enc1"), ENCLAVE_ID)).toBe(false);
    expect(isRunning("[]", ENCLAVE_ID)).toBe(false);
  });

  it("runs the enclave without debug flags and reports failure when it disappears", async () => {
    const calls: string[][] = [];
    let polls = 0;
    const cli: NitroCli = async (args) => {
      calls.push(args);
      if (args[0] === "run-enclave") return RUN_OUTPUT;
      return polls++ < 2 ? describeOutput("RUNNING") : "[]";
    };
    const launched = await new NitroLauncher(launchOptions, cli).start();
    expect(await launched.exited).toBe(1);
    expect(calls[0]).toEqual([
      "run-enclave",
      "--eif-path",
      "/opt/signer.eif",
      "--cpu-count",
      "2",
      "--memory",
      "2048",
      "--enclave-cid",
      "16",
    ]);
    // Either flag zeroes the PCRs
    expect(calls.flat()).not.toContain("--debug-mode");
    expect(calls.flat()).not.toContain("--attach-console");
  });

  it("terminates the enclave on stop and reports a clean exit", async () => {
    const calls: string[][] = [];
    const cli: NitroCli = async (args) => {
      calls.push(args);
      return args[0] === "run-enclave" ? RUN_OUTPUT : describeOutput("RUNNING");
    };
    const launched = await new NitroLauncher(launchOptions, cli).start();
    await launched.stop();
    expect(await launched.exited).toBe(0);
    expect(calls).toContainEqual(["terminate-enclave", "--enclave-id", ENCLAVE_ID]);
  });

  it("does not terminate an enclave that stops by itself within the grace period", async () => {
    const calls: string[][] = [];
    let stopping = false;
    const cli: NitroCli = async (args) => {
      calls.push(args);
      if (args[0] === "run-enclave") return RUN_OUTPUT;
      // The signer exits a little after it was asked to: its `init` reboots the enclave
      return stopping ? "[]" : describeOutput("RUNNING");
    };
    const launched = await new NitroLauncher(launchOptions, cli).start();
    setTimeout(() => {
      stopping = true;
    }, 30);
    await launched.stop(5000);
    expect(await launched.exited).toBe(0);
    expect(calls.some((args) => args[0] === "terminate-enclave")).toBe(false);
  });

  it("terminates an enclave that is still running after the grace period", async () => {
    const calls: string[][] = [];
    const cli: NitroCli = async (args) => {
      calls.push(args);
      return args[0] === "run-enclave" ? RUN_OUTPUT : describeOutput("RUNNING");
    };
    const launched = await new NitroLauncher(launchOptions, cli).start();
    const started = Date.now();
    await launched.stop(60);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(await launched.exited).toBe(0);
    expect(calls).toContainEqual(["terminate-enclave", "--enclave-id", ENCLAVE_ID]);
  });

  it("reports a clean stop when the enclave ended by itself just before terminate-enclave", async () => {
    let terminated = false;
    const cli: NitroCli = async (args) => {
      if (args[0] === "run-enclave") return RUN_OUTPUT;
      if (args[0] === "terminate-enclave") {
        terminated = true;
        throw new Error("nitro-cli terminate-enclave failed: no such enclave");
      }
      // Running at every look until terminate-enclave is tried; gone when looked at again
      return terminated ? "[]" : describeOutput("RUNNING");
    };
    const launched = await new NitroLauncher({...launchOptions, pollMs: 10_000}, cli).start();
    await launched.stop(0);
    expect(terminated).toBe(true);
    expect(await launched.exited).toBe(0);
  });

  it("fails the stop when terminate-enclave fails and the enclave is still running", async () => {
    const cli: NitroCli = async (args) => {
      if (args[0] === "run-enclave") return RUN_OUTPUT;
      if (args[0] === "terminate-enclave") throw new Error("nitro-cli terminate-enclave failed: E11");
      return describeOutput("RUNNING");
    };
    const launched = await new NitroLauncher({...launchOptions, pollMs: 10_000}, cli).start();
    await expect(launched.stop(0)).rejects.toThrow("E11");
    expect(await launched.exited).toBe(1);
  });

  it("keeps watching when describe-enclaves itself fails", async () => {
    let polls = 0;
    const cli: NitroCli = async (args) => {
      if (args[0] === "run-enclave") return RUN_OUTPUT;
      if (polls++ < 2) throw new Error("nitro-cli: device busy");
      return "[]";
    };
    const launched = await new NitroLauncher(launchOptions, cli).start();
    expect(await launched.exited).toBe(1);
    expect(polls).toBe(3);
  });

  it("fails the launch when run-enclave fails", async () => {
    const cli: NitroCli = async () => {
      throw new Error("E26: insufficient memory");
    };
    await expect(new NitroLauncher(launchOptions, cli).start()).rejects.toThrow("E26");
  });
});

describe("ChildProcessLauncher", () => {
  it("kills a child that ignores SIGTERM after a bounded wait", async () => {
    vi.useFakeTimers();
    const child = new childProcess.ChildProcess();
    const spawn = vi.spyOn(childProcess, "spawn").mockReturnValue(child);
    syncBuiltinESMExports();
    const signals: string[] = [];
    vi.spyOn(child, "kill").mockImplementation((signal) => {
      signals.push(String(signal));
      if (signal === "SIGKILL") child.emit("close", null, signal);
      return true;
    });
    try {
      const launched = await new ChildProcessLauncher("signer", []).start();
      const stopping = launched.stop(100);
      await vi.advanceTimersByTimeAsync(100);
      expect(signals).toEqual(["SIGTERM"]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      await stopping;
      expect(await launched.exited).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      child.emit("close", null, "SIGKILL");
      spawn.mockRestore();
      syncBuiltinESMExports();
      vi.useRealTimers();
    }
  });

  it("clears the grace timer when the child exits early", async () => {
    vi.useFakeTimers();
    const child = new childProcess.ChildProcess();
    const spawn = vi.spyOn(childProcess, "spawn").mockReturnValue(child);
    syncBuiltinESMExports();
    try {
      const launched = await new ChildProcessLauncher("signer", []).start();
      const stopping = launched.stop(30_000);
      child.emit("close", 0, null);
      await stopping;
      expect(await launched.exited).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      spawn.mockRestore();
      syncBuiltinESMExports();
      vi.useRealTimers();
    }
  });

  it("reports the child's exit code", async () => {
    const launched = await new ChildProcessLauncher(process.execPath, ["-e", "process.exit(3)"]).start();
    expect(await launched.exited).toBe(3);
  });

  it("stops the child with SIGTERM, which is not a clean exit unless the child handles it", async () => {
    const handled = await new ChildProcessLauncher(process.execPath, [
      "-e",
      "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)",
    ]).start();
    // Give the child time to install its handler
    await new Promise((resolve) => setTimeout(resolve, 300));
    await handled.stop();
    expect(await handled.exited).toBe(0);

    const unhandled = await new ChildProcessLauncher(process.execPath, ["-e", "setInterval(() => {}, 1000)"]).start();
    await unhandled.stop();
    expect(await unhandled.exited).toBe(1);
  });

  it("lets a child that stops by itself within the grace period finish", async () => {
    const launched = await new ChildProcessLauncher(process.execPath, [
      "-e",
      // SIGTERM would be reported as 1: this child must not get one
      "setTimeout(() => process.exit(0), 200)",
    ]).start();
    await launched.stop(10_000);
    expect(await launched.exited).toBe(0);
  });

  it("reports failure for a command that cannot start", async () => {
    const launched = await new ChildProcessLauncher("/nonexistent/remote-signer", []).start();
    expect(await launched.exited).toBe(1);
  });
});
