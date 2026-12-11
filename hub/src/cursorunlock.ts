import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, HOME } from "./config.ts";

/**
 * Release builds of Cursor (since the Grok Build update) quit when started with
 * `--remote-debugging-port`, which is how Helm drives the desktop app. The refusal is one check in
 * the app's startup script; this turns that check off. Updates replace the script, so it runs again
 * before every launch Helm makes, and does nothing when the check is already off or absent.
 */
export const CURSOR_BUNDLE_ID = "com.todesktop.230313mzl4w4u92";

/** Fresh installs are named "Grok Build"; installs that updated in place keep "Cursor". */
const CANDIDATES = ["Cursor.app", "Grok Build.app"].flatMap((name) => [
  path.join("/Applications", name),
  path.join(HOME, "Applications", name),
]);

function isCursor(app: string): boolean {
  try {
    return fs.readFileSync(path.join(app, "Contents/Info.plist"), "latin1").includes(CURSOR_BUNDLE_ID);
  } catch {
    return false;
  }
}

/** The installed Cursor app, preferring `preferred` (the one macOS resolves for the bundle id). */
export function cursorApp(preferred?: string): string | undefined {
  const list = preferred ? [preferred, ...CANDIDATES] : CANDIDATES;
  return list.find((app) => isCursor(app));
}

/**
 * Every build so far reads the switch with
 * `var X=f(process.argv,e=>app.commandLine.hasSwitch(e));` and then tests `X!==void 0`, either as
 * `X!==void 0&&!fuseOn()&&(…)` or `if(X!==void 0&&!fuseOn()){…}`. Prefixing the test with `false&&`
 * turns it off in both.
 */
const CHECK = /(var (\w+)=\w+\(process\.argv,\w+=>\w+\.commandLine\.hasSwitch\(\w+\)\);(?:if\()?)(\2!==void 0)/;
const DONE = [
  /commandLine\.hasSwitch\(\w+\)\);(?:if\()?false&&\w+!==void 0/,
  /false&&\(process\.stderr\.write\(`\$\{\w+\} is not supported in this build/,
];
/** Text from the refusal, to tell a changed check apart from a build without one. */
const REFUSAL = /debugger switches|is not supported in this build/;

export type UnlockResult =
  | { state: "unlocked"; app: string; version?: string; backup: string }
  | { state: "already" | "notNeeded"; app: string; version?: string }
  | { state: "notInstalled" }
  | { state: "unsupported"; app: string; version?: string }
  | { state: "denied" | "failed"; app: string; version?: string; error: string };

function cursorVersion(app: string): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(app, "Contents/Resources/app/package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
}

export function unlockCursor(preferred?: string): UnlockResult {
  const app = cursorApp(preferred);
  const main = app && path.join(app, "Contents/Resources/app/out/main.js");
  if (!app || !main || !fs.existsSync(main)) return { state: "notInstalled" };
  const version = cursorVersion(app);
  let src: string;
  try {
    src = fs.readFileSync(main, "utf8");
  } catch (e: any) {
    return { state: "failed", app, version, error: e.message };
  }
  if (DONE.some((r) => r.test(src))) return { state: "already", app, version };
  if (!CHECK.test(src)) return REFUSAL.test(src) ? { state: "unsupported", app, version } : { state: "notNeeded", app, version };

  const dir = path.join(DATA_DIR, "cursor-original");
  const backup = path.join(dir, `main-${version || "unknown"}.js`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, src);
    const tmp = `${main}.helm-${process.pid}`;
    fs.writeFileSync(tmp, src.replace(CHECK, "$1false&&$3"));
    fs.renameSync(tmp, main);
  } catch (e: any) {
    // macOS's App Management permission guards other apps' bundles.
    const denied = e.code === "EPERM" || e.code === "EACCES";
    return { state: denied ? "denied" : "failed", app, version, error: e.message };
  }
  return { state: "unlocked", app, version, backup };
}
