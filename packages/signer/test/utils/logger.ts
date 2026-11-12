import {vi} from "vitest";
import {Logger} from "@lodestar/utils";

export type MockLogger = {[K in keyof Logger]: ReturnType<typeof vi.fn<Logger[K]>>};

export function getMockLogger(): MockLogger {
  return {
    error: vi.fn<Logger["error"]>(),
    warn: vi.fn<Logger["warn"]>(),
    info: vi.fn<Logger["info"]>(),
    verbose: vi.fn<Logger["verbose"]>(),
    debug: vi.fn<Logger["debug"]>(),
  };
}
