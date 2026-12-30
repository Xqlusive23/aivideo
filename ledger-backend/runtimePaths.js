// runtimePaths.js — shared persistent storage locations for sidecar runtimes.
// Railway's ephemeral container filesystem is tiny; the persistent Volume that
// holds ledger.db has ample space and survives redeploys.

import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const DB_ABS_PATH = path.resolve(process.cwd(), process.env.DB_PATH || "ledger.db");

export const PERSISTENT_DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.dirname(DB_ABS_PATH);

export const APP_RUNTIMES_DIR = path.join(PERSISTENT_DATA_DIR, "app-runtimes");

export function getFreeMb(dirPath) {
  try {
    const st = fs.statfsSync(dirPath, { bigint: true });
    return Math.round(Number(st.bavail * st.bsize) / (1024 * 1024));
  } catch {
    return -1;
  }
}

// Extract a .tar.gz directly from an HTTP URL stream into destDir with system tar.
// Writes NO archive file to disk (halves peak disk footprint and avoids ENOSPC on temp files).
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
