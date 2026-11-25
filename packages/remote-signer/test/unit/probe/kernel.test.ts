import fs from "node:fs";
import {afterEach, describe, expect, it, vi} from "vitest";
import {kernelLog, rawVsockLog} from "../../../src/probe/kernel.js";

describe("kernel log snapshot", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uses nonblocking reads, tolerates overwritten records and closes at EAGAIN", () => {
    const open = vi.spyOn(fs, "openSync").mockReturnValue(42);
    const close = vi.spyOn(fs, "closeSync").mockReturnValue(undefined);
    vi.spyOn(fs, "readSync")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(), {code: "EPIPE"});
      })
      .mockImplementationOnce((_fd, buffer) =>
        Buffer.from("6,1,1234,-;random: crng init done\n").copy(buffer as Buffer)
      )
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(), {code: "EAGAIN"});
      });
    expect(kernelLog()).toEqual({
      records: ["6,1,1234,-;random: crng init done\n"],
      lostRecords: true,
      truncated: false,
    });
    expect(open).toHaveBeenCalledWith("/dev/kmsg", fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    expect(close).toHaveBeenCalledWith(42);
  });

  it("returns permission failure without fabricating an empty successful snapshot", () => {
    vi.spyOn(fs, "openSync").mockImplementation(() => {
      throw Object.assign(new Error(), {code: "EPERM"});
    });
    expect(kernelLog()).toEqual({records: [], lostRecords: false, error: "EPERM"});
  });

  it("bounds a continuously growing log and closes the descriptor", () => {
    vi.spyOn(fs, "openSync").mockReturnValue(42);
    const close = vi.spyOn(fs, "closeSync").mockReturnValue(undefined);
    const read = vi.spyOn(fs, "readSync").mockReturnValue(64 * 1024);
    expect(kernelLog()).toMatchObject({truncated: true});
    expect(read).toHaveBeenCalledTimes(128);
    expect(close).toHaveBeenCalledWith(42);
  });

  it("bounds the raw write log and reports truncation", () => {
    vi.spyOn(fs, "openSync").mockReturnValue(42);
    const close = vi.spyOn(fs, "closeSync").mockReturnValue(undefined);
    const read = vi.spyOn(fs, "readSync").mockReturnValue(1024 * 1024);
    vi.spyOn(fs, "fstatSync").mockReturnValue({size: 2 * 1024 * 1024} as fs.Stats);
    expect(rawVsockLog()).toMatchObject({truncated: true});
    expect(read).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith(42);
  });
});
