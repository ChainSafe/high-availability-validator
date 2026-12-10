// Loaded into a signer process that an end-to-end test starts (`node --import`, through
// NODE_OPTIONS). Test only: it is not part of the package.
//
// A signer refuses every duty at or below the slot it booted in (the boot floor). A signer that
// starts now therefore signs no block until the next slot and no attestation until the next
// epoch, and a test cannot wait that long. While the file named by
// REMOTE_SIGNER_TEST_BOOT_CLOCK_FILE exists, the trusted-host clock of this process reads as if
// the process had started at REMOTE_SIGNER_TEST_BOOT_TIME_MS. The test removes the file once the
// signer is ready, and from then on the clock is the host's again.
//
// Only `SystemClock` is changed. `Date.now` is not: the file store compares it with file times.
import fs from "node:fs";
import {SystemClock} from "@lodestar/clock";

const file = process.env.REMOTE_SIGNER_TEST_BOOT_CLOCK_FILE;
const bootTimeMs = Number(process.env.REMOTE_SIGNER_TEST_BOOT_TIME_MS);

if (file !== undefined && file !== "" && Number.isFinite(bootTimeMs)) {
  const shiftMs = Date.now() - bootTimeMs;
  const real = {
    nowMs: SystemClock.prototype.nowMs,
    nowIntervalMs: SystemClock.prototype.nowIntervalMs,
    estimateNowMs: SystemClock.prototype.estimateNowMs,
  };
  /** True while the test holds the clock back. Once it lets go, the real methods are put back. */
  const booting = () => {
    if (fs.existsSync(file)) return true;
    Object.assign(SystemClock.prototype, real);
    return false;
  };
  SystemClock.prototype.nowMs = function nowMs() {
    return booting() ? Date.now() - shiftMs : real.nowMs.call(this);
  };
  SystemClock.prototype.estimateNowMs = function estimateNowMs() {
    return booting() ? Date.now() - shiftMs : real.estimateNowMs.call(this);
  };
  SystemClock.prototype.nowIntervalMs = function nowIntervalMs() {
    if (!booting()) return real.nowIntervalMs.call(this);
    const nowMs = Date.now() - shiftMs;
    return {earliestMs: nowMs, latestMs: nowMs};
  };
}
