import { spawn } from "node:child_process";

export interface PlotWakeLock {
  release(): Promise<void>;
}

// The child holds logind's inhibitor until stdin closes. A pipe (rather than
// sleep infinity) also releases the lock when the parent process crashes.
const holder = "process.stdout.write('WHITEAXE_READY\\n'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0));";

export async function acquireLinuxWakeLock(spawnProcess: typeof spawn = spawn, timeoutMs = 3000): Promise<PlotWakeLock> {
  const child = spawnProcess("systemd-inhibit", [
    "--what=sleep:idle", "--mode=block", "--who=Whiteaxe",
    "--why=Active pen plot", "--no-ask-password",
    process.execPath, "-e", holder,
  ], { stdio: ["pipe", "pipe", "pipe"] });
  let closed = false;
  let released = false;
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => { closed = true; resolve(); });
  });
  // Closing the pipe is safe even if the child has already exited.
  child.stdin?.on("error", () => {});
  let diagnostic = "";
  child.stderr?.on("data", (chunk) => { diagnostic = (diagnostic + String(chunk)).slice(-1000); });
  const release = async () => {
    if (released) return;
    released = true;
    child.stdin?.end();
    if (closed) return;
    const timer = setTimeout(() => { if (!closed) child.kill(); }, timeoutMs);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("Timed out acquiring Linux sleep inhibitor.")), timeoutMs);
      const cleanup = () => clearTimeout(timer);
      child.on("error", (error) => { cleanup(); reject(error); });
      child.once("close", () => {
        cleanup();
        reject(new Error(diagnostic.trim() || "systemd-inhibit exited before acquiring the lock."));
      });
      child.stdout?.on("data", (chunk) => {
        output = (output + String(chunk)).slice(-1000);
        if (output.includes("WHITEAXE_READY\n")) { cleanup(); resolve(); }
      });
    });
    return { release };
  } catch (error) {
    await release();
    throw error;
  }
}

/** Best effort: a denied inhibitor must be visible, not silently claimed. */
export async function acquirePlotWakeLock(): Promise<PlotWakeLock | null> {
  try {
    if (process.platform === "linux") {
      const lock = await acquireLinuxWakeLock();
      console.log("Whiteaxe: Linux sleep inhibitor active.");
      return lock;
    }
    if (process.platform === "darwin") {
      const { WakeLock } = await import("wake-lock");
      const lock = new WakeLock("saxi plotting");
      return { release: async () => { lock.release(); } };
    }
    console.warn("Whiteaxe: automatic sleep protection unavailable on this platform.");
  } catch (error) {
    console.warn("Whiteaxe: could not prevent sleep:", error instanceof Error ? error.message : String(error));
    console.warn("Disable automatic suspension manually before a long plot.");
  }
  return null;
}
