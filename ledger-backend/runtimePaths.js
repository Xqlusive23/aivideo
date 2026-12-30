// runtimePaths.js — persistent vs ephemeral storage layout for sidecar runtimes.
// Lesson from production: ledger.db may live on a small/full /data Volume, and
// writing runtimes beside ledger.db starves SQLite of disk. Runtimes therefore
// live in /tmp/app-runtimes (ephemeral, budget-guarded) while /data stays free
// exclusively for database & session data.

import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const SRC_ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const DB_ABS_PATH = path.resolve(process.cwd(), process.env.DB_PATH || "ledger.db");
export const DB_DIR = path.dirname(DB_ABS_PATH);
const IS_WIN = process.platform === "win32";

export const APP_RUNTIMES_DIR = process.env.APP_RUNTIMES_DIR || path.join(os.tmpdir(), "app-runtimes");

export function getFreeMb(dirPath) {
  try {
    const st = fs.statfsSync(dirPath, { bigint: true });
    return Math.round(Number(st.bavail * st.bsize) / (1024 * 1024));
  } catch {
    return -1;
  }
}

export function attachSafeLogStream(stream) {
  // Never let an ENOSPC error on a log file crash the server process.
  stream.on("error", () => {});
  return stream;
}

// One-time startup cleanup of partial archives and duplicate runtime copies that
// may have filled ephemeral or DB filesystems. NEVER touches ledger.db or user sessions.
(function emergencyDiskCleanup() {
  try {
    const dirsToRemove = [
      // Any runtime payload accidentally placed beside ledger.db on the DB volume:
      path.join(DB_DIR, "app-runtimes"),
      // Previous orphaned root-dir runtimes on Linux:
      ...(IS_WIN ? [] : [
        path.join(DB_DIR, "python312"),
        path.join(DB_DIR, "bin"),
        path.join(DB_DIR, ".venv-telegram"),
        path.join(DB_DIR, "signal-runtime"),
        path.join(DB_DIR, ".venv-telegram-bootstrap"),
        path.join(SRC_ROOT_DIR, "python312"),
        path.join(SRC_ROOT_DIR, "bin"),
        path.join(SRC_ROOT_DIR, ".venv-telegram"),
        path.join(SRC_ROOT_DIR, "signal-runtime", "jre25.tar.gz"),
      ]),
    ];
    for (const d of dirsToRemove) {
      // Guardrail: only remove known runtime folder names, never DB_DIR itself.
      const base = path.basename(d);
      if (["app-runtimes", "python312", "bin", ".venv-telegram", "signal-runtime", ".venv-telegram-bootstrap"].includes(base)) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    // Clean npm cached download tarballs (never installed node_modules).
    try { fs.rmSync(path.join(os.homedir(), ".npm", "_cacache"), { recursive: true, force: true }); } catch { /* ignore */ }
    fs.mkdirSync(APP_RUNTIMES_DIR, { recursive: true });
    console.log(
      `[runtime-paths] cleanup done — free MB: tmp=${getFreeMb(os.tmpdir())}, dbDir=${getFreeMb(DB_DIR)}, cwd=${getFreeMb(process.cwd())}`
    );
  } catch (e) {
    console.warn("[runtime-paths] cleanup warning:", e?.message);
  }
})();

export async function extractTarGzUrl(url, destDir, stripComponents = 0) {
  fs.mkdirSync(destDir, { recursive: true });
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(360000) });
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}) from ${url}`);

  const args = ["-xzf", "-", "-C", destDir];
  if (stripComponents > 0) args.push(`--strip-components=${stripComponents}`);
  const tar = spawn("tar", args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  let errText = "";
  tar.stderr.on("data", (d) => {
    errText += d.toString();
    if (errText.length > 4000) errText = errText.slice(-2000);
  });
  const done = new Promise((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tar failed (code ${code}): ${errText.slice(-300)}`));
    });
  });

  await pipeline(Readable.fromWeb(res.body), tar.stdin);
  await done;
}
