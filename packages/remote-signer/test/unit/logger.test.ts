import {describe, expect, it} from "vitest";
import {LogLevel} from "@lodestar/logger";
import {createLogger} from "../../src/logger.js";

describe("createLogger", () => {
  it("returns a lodestar node logger", () => {
    const logger = createLogger({level: LogLevel.error});
    for (const level of ["error", "warn", "info", "verbose", "debug"] as const) {
      expect(typeof logger[level]).toBe("function");
    }
    expect(logger.toOpts().level).toBe(LogLevel.error);
  });
});
