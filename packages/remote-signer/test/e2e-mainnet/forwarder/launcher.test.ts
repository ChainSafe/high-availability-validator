import {describe, expect, it} from "vitest";
import {ChildProcessLauncher} from "../../utils/mock/childProcessLauncher.js";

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
