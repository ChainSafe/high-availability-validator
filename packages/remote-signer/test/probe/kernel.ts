import crypto from "node:crypto";
import fs from "node:fs";

// Diagnostics preserve read failures: missing, permission denied and empty are different evidence.
function read(file: string): {text: string} | {error: string} {
  try {
    return {text: fs.readFileSync(file, "utf8").trim()};
  } catch (e) {
    return {error: (e as NodeJS.ErrnoException).code ?? String(e)};
  }
}

/** The raw helper's log is a regular tmpfs file, capped here during pressure tests. */
export function rawVsockLog(): unknown {
  let fd: number | undefined;
  try {
    fd = fs.openSync("/tmp/raw-vsock.jsonl", "r");
    const buffer = Buffer.alloc(1024 * 1024);
    const length = fs.readSync(fd, buffer);
    return {text: buffer.toString("utf8", 0, length), truncated: fs.fstatSync(fd).size > length};
  } catch (e) {
    return {error: (e as NodeJS.ErrnoException).code ?? String(e)};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function kernelState(): unknown {
  const symbols = read("/proc/kallsyms");
  const iomem = read("/proc/iomem");
  const started = performance.now();
  crypto.randomBytes(32);
  return {
    timeMs: Date.now(),
    randomBytesMs: performance.now() - started,
    startup: read("/tmp/kernel-facts.json"),
    rawVsock: rawVsockLog(),
    exists: Object.fromEntries(
      ["/proc/kcore", "/dev/mem", "/dev/port", "/proc/modules", "/dev/ptp0"].map((path) => [path, fs.existsSync(path)])
    ),
    lockdown: read("/sys/kernel/security/lockdown"),
    meminfo: read("/proc/meminfo"),
    cgroups: read("/proc/cgroups"),
    cpuinfo: read("/proc/cpuinfo"),
    kernelText: "text" in symbols ? symbols.text.split("\n").filter((line) => /\s_text$/.test(line)) : symbols,
    kernelCode: "text" in iomem ? iomem.text.split("\n").filter((line) => line.includes("Kernel code")) : iomem,
  };
}

/** /dev/kmsg never reaches EOF. Nonblocking reads stop at EAGAIN and retain record timestamps. */
export function kernelLog(): unknown {
  let fd: number | undefined;
  const records: string[] = [];
  let bytes = 0;
  let lostRecords = false;
  try {
    fd = fs.openSync("/dev/kmsg", fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const buffer = Buffer.alloc(64 * 1024);
    for (let i = 0; i < 8192 && bytes < 8 * 1024 * 1024; i++) {
      try {
        const length = fs.readSync(fd, buffer);
        if (length === 0) return {records, lostRecords, truncated: false};
        records.push(buffer.toString("utf8", 0, length));
        bytes += length;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EAGAIN") return {records, lostRecords, truncated: false};
        if (code === "EPIPE") {
          lostRecords = true;
          continue;
        }
        throw e;
      }
    }
    return {records, lostRecords, truncated: true};
  } catch (e) {
    return {records, lostRecords, error: (e as NodeJS.ErrnoException).code ?? String(e)};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
