import {describe, expect, it} from "vitest";
import {NitroCli, NitroLauncher} from "../../../src/forwarder/launcher.js";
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
});

describe("ChildProcessLauncher", () => {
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
