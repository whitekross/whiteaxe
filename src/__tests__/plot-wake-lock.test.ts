import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { acquireLinuxWakeLock } from "../plot-wake-lock.js";

// Substitute a local Node child, never ask logind to change the CI host's power state.
function fakeInhibitor(script: string) {
  const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
  const launch = vi.fn(() => child) as unknown as typeof spawn;
  return { child, launch };
}

describe("Linux sleep inhibitor", () => {
  it("waits for readiness and releases the holder by closing stdin", async () => {
    const { child, launch } = fakeInhibitor("process.stdout.write('WHITEAXE_READY\\n'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));");
    const lock = await acquireLinuxWakeLock(launch);
    expect(launch).toHaveBeenCalledWith("systemd-inhibit", expect.arrayContaining(["--what=sleep:idle", "--mode=block", "--no-ask-password"]), expect.any(Object));
    expect(child.exitCode).toBeNull();
    await lock.release();
    expect(child.exitCode).toBe(0);
    await lock.release();
  });
  it("reports a denied inhibitor instead of claiming protection", async () => {
    const { child, launch } = fakeInhibitor("process.stderr.write('Access denied'); process.exit(1);");
    await expect(acquireLinuxWakeLock(launch)).rejects.toThrow("Access denied");
    expect(child.exitCode).toBe(1);
  });
  it("cleans up a holder that never acknowledges acquisition", async () => {
    const { child, launch } = fakeInhibitor("process.stdin.resume(); process.stdin.on('end', () => process.exit(0));");
    await expect(acquireLinuxWakeLock(launch, 300)).rejects.toThrow("Timed out");
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
});
