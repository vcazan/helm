import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.ts";

/**
 * Release builds of Cursor (since the Grok Build update) quit when started with
 * `--remote-debugging-port`, which is how Helm drives the desktop app. The refusal is one check in
 * the app's startup script; this turns that check off. Updates replace the script, so it runs again
 * before every launch Helm makes, and does nothing when the check is already off or absent.
 */
export const CURSOR_APP = "/Applications/Cursor.app";
const MAIN = path.join(CURSOR_APP, "Contents/Resources/app/out/main.js");

/** `X!==void 0&&!fuseOn()&&(process.stderr.write(`${X} is not supported in this build.` */
const CHECK = /(\w+)!==void 0&&!\w+\(\)&&(\(process\.stderr\.write\(`\$\{\1\} is not supported in this build)/;
const DONE = /false&&\(process\.stderr\.write\(`\$\{\w+\} is not supported in this build/;

export type UnlockResult =
  | { state: "unlocked"; version?: string; backup: string }
  | { state: "already" | "notNeeded"; version?: string }
  | { state: "notInstalled" }
  | { state: "denied" | "failed"; version?: string; error: string };

function cursorVersion(): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(CURSOR_APP, "Contents/Resources/app/package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
}

export function unlockCursor(): UnlockResult {
  if (!fs.existsSync(MAIN)) return { state: "notInstalled" };
  const version = cursorVersion();
  let src: string;
  try {
    src = fs.readFileSync(MAIN, "utf8");
  } catch (e: any) {
    return { state: "failed", version, error: e.message };
  }
  if (DONE.test(src)) return { state: "already", version };
  if (!CHECK.test(src)) return { state: "notNeeded", version };

  const dir = path.join(DATA_DIR, "cursor-original");
  const backup = path.join(dir, `main-${version || "unknown"}.js`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, src);
    const tmp = `${MAIN}.helm-${process.pid}`;
    fs.writeFileSync(tmp, src.replace(CHECK, "false&&$2"));
    fs.renameSync(tmp, MAIN);
  } catch (e: any) {
    // macOS's App Management permission guards other apps' bundles.
    const denied = e.code === "EPERM" || e.code === "EACCES";
    return { state: denied ? "denied" : "failed", version, error: e.message };
  }
  return { state: "unlocked", version, backup };
}
