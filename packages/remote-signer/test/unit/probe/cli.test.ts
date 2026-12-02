import {describe, expect, it} from "vitest";
import {getRemoteSignerCli} from "../../../src/cli/cli.js";
import {getProbeCli} from "../../probe/cli.js";

describe("probe CLI separation", () => {
  it("does not expose the diagnostic command through the production CLI", async () => {
    const cli = getRemoteSignerCli(["enclave-probe"])
      .exitProcess(false)
      .fail((msg, err) => {
        throw err ?? new Error(msg);
      });
    await expect(async () => cli.parseAsync()).rejects.toThrow("Unknown argument: enclave-probe");
  });

  it("registers the diagnostic command only on the test CLI", async () => {
    // Reaching this platform factory proves parsing dispatched to the probe command.
    const cli = getProbeCli(
      ["enclave-probe", "--tee", "test"],
      [
        {
          name: "test",
          launch: async () => {
            throw new Error("Unexpected parent launch");
          },
          createPlatform: async () => {
            throw new Error("Probe platform selected");
          },
        },
      ]
    )
      .exitProcess(false)
      .fail((msg, err) => {
        throw err ?? new Error(msg);
      });
    await expect(cli.parseAsync()).rejects.toThrow("Probe platform selected");
  });
});
