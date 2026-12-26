// `electron-vite <dev|preview>` under the app's own name and icon.
//
// macOS reads the Dock name, the menu-bar name and the icon from the running .app bundle, and in
// development that bundle is the stock Electron.app: `app.setName` cannot change them. So on macOS
// this launches a renamed copy of Electron.app, kept in node_modules/.cache and rebuilt when
// Electron, the icon or this script changes. The copy is an APFS clone where possible, so it takes
// almost no disk space. Elsewhere, or if the copy fails, the stock Electron runs.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "code-graph";
const BUNDLE_ID = "ai.lichens.code-graph";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

/** The branded copy's executable, building the copy first when it is missing or out of date. */
export function brandedElectron() {
  const source = join(dirname(require.resolve("electron/package.json")), "dist");
  const icon = join(appRoot, "resources/icon.icns");
  const stamp = createHash("sha256")
    .update(readFileSync(join(source, "version")))
    .update(readFileSync(icon))
    .update(readFileSync(fileURLToPath(import.meta.url)))
    .digest("hex");

  const cache = join(appRoot, "node_modules/.cache/electron-app");
  const bundle = join(cache, `${NAME}.app`);
  const stampFile = join(cache, "stamp");
  // The executable keeps its name: Electron finds its helper apps from it.
  const executable = join(bundle, "Contents/MacOS/Electron");
  if (existsSync(executable) && existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp) return executable;

  // Built aside, then renamed, and stamped last: an interrupted build is never taken for a good one.
  const tmp = join(cache, `tmp-${process.pid}.app`);
  mkdirSync(cache, { recursive: true });
  try {
    cpSync(join(source, "Electron.app"), tmp, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    // A new icon file name, because macOS caches icons by bundle and name.
    const iconName = `icon-${stamp.slice(0, 8)}.icns`;
    cpSync(icon, join(tmp, "Contents/Resources", iconName));
    const plist = join(tmp, "Contents/Info.plist");
    const values = {
      CFBundleName: NAME,
      CFBundleDisplayName: NAME,
      CFBundleIdentifier: BUNDLE_ID,
      CFBundleIconFile: iconName,
    };
    for (const [key, value] of Object.entries(values)) {
      execFileSync("plutil", ["-replace", key, "-string", value, plist]);
    }
    rmSync(stampFile, { force: true });
    rmSync(bundle, { recursive: true, force: true });
    renameSync(tmp, bundle);
    writeFileSync(stampFile, stamp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return executable;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { ...process.env };
  if (process.platform === "darwin" && !env.ELECTRON_EXEC_PATH) {
    try {
      env.ELECTRON_EXEC_PATH = brandedElectron();
    } catch (err) {
      console.warn(`[run-app] running as plain Electron, without the app's name and icon: ${err.message}`);
    }
  }
  const cli = join(dirname(require.resolve("electron-vite/package.json")), "bin/electron-vite.js");
  const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { cwd: appRoot, env, stdio: "inherit" });
  // Ctrl-C reaches the whole process group; wait for the child to stop instead of leaving it behind.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("exit", (code, signal) => process.exit(code ?? (signal === "SIGINT" ? 130 : 1)));
}
