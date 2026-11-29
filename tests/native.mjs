// Opt-in real desktop regression. Uses the signed, installed 1Act.app; never grants TCC itself.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MacComputerUseClient } from "../src/mac-client.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "1act-native-"));
const app = "org.1act.NativeFixture";
const bundle = path.join(tmp, "NativeFixture.app");
const contents = path.join(bundle, "Contents");
fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
fs.writeFileSync(path.join(contents, "Info.plist"), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${app}</string><key>CFBundleExecutable</key><string>NativeFixture</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
execFileSync("swiftc", ["-parse-as-library", path.join(root, "tests/fixtures/NativeFixture.swift"), path.join(root, "tests/fixtures/DesktopGuard.swift"), "-o", path.join(contents, "MacOS/NativeFixture")]);
const target = path.join(tmp, "目录😀");
fs.mkdirSync(path.join(target, "visible-child-folder"), { recursive: true });
const activationLog = path.join(tmp, "activations.txt");
fs.writeFileSync(activationLog, "");
const client = new MacComputerUseClient({ runtimeDir: path.join(tmp, "native-runtime") });
client.hudEnabled = false;
const hostPID = (await client.checkPermissions()).frontmostPID;
assert.ok(hostPID > 0, "Native runtime must provide a host PID before testing");
const failurePath = path.join(root, "test-results/native-desktop-violation.json");
fs.mkdirSync(path.dirname(failurePath), { recursive: true });
fs.rmSync(failurePath, { force: true });
fs.rmSync(failurePath + ".coverage.json", { force: true });
const launchArgs = ["-g", "-n", "-a", bundle];
for (const [key, value] of Object.entries({ ONEACT_FIXTURE_DIRECTORY: target, ONEACT_FIXTURE_ACTIVATIONS: activationLog, ONEACT_FIXTURE_HOST_PID: String(hostPID), ONEACT_FIXTURE_FAILURE: failurePath })) launchArgs.push("--env", `${key}=${value}`);
const proc = spawn("/usr/bin/open", launchArgs, { stdio: "ignore" });
let fixturePID;
let failed = 0;
const state = () => client.getAppState(app);
async function until(predicate, message) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (fs.existsSync(failurePath)) throw new Error(`Desktop intrusion detected; fixture stopped. See ${failurePath}`);
    try {
      const s = await state();
      if (predicate(s)) return s;
    } catch (error) {
      if (!error.message.includes("Application not found")) throw error;
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(message);
}
async function check(name, fn) {
  try { await fn(); console.log(`[PASS] ${name}`); }
  catch (error) {
    failed++;
    console.error(`[FAIL] ${name}: ${error.message}`);
    if (!fs.existsSync(failurePath)) console.error((await state()).text);
    else throw error;
  }
}
const index = (s, label) => {
  const line = s.text.split("\n").find(x => x.includes(label) && /\[\d+\]/.test(x));
  assert.ok(line, `AX element missing: ${label}`);
  return Number(line.match(/\[(\d+)\]/)[1]);
};
try {
  await client.clearCancelled();
  const perms = await client.checkPermissions();
  assert.equal(perms.accessibility, true, "Grant Accessibility to the installed 1Act.app before running native tests");
  fixturePID = (await until(s => s.text.includes("Choose test directory"), "Fixture did not appear")).pid;
  if (process.env.ONEACT_NATIVE_OBSERVER_GATE) {
    console.log(`READY_FOR_NATIVE_OBSERVER pid=${fixturePID} app=${app}`);
    const deadline = Date.now() + 45000;
    while (!fs.existsSync(process.env.ONEACT_NATIVE_OBSERVER_GATE)) {
      if (Date.now() >= deadline) throw new Error("Observer did not release the test gate");
      if (fs.existsSync(failurePath)) throw new Error("Desktop intrusion before observer gate");
      await new Promise(r => setTimeout(r, 100));
    }
  }
  await check("capture follows the focused window rather than largest unrelated window", async () => {
    await client.click(app, index(await state(), 'textField "Unicode input"'));
    const s = await client.getAppState(app, { includeScreenshot: true, screenshotPath: path.join(tmp, "primary.png") });
    assert.ok(s.screenshotPath, "Capture failed");
    const png = fs.readFileSync(s.screenshotPath);
    assert.ok(png.readUInt32BE(16) >= 1280 && png.readUInt32BE(16) < 1500, "Expected the 640pt focused window at 2x, including window shadow insets");
  });
  await check("Unicode text reaches the selected background app", async () => {
    const s = await state();
    await client.click(app, index(s, 'textField "Unicode input"'), { foreground: false });
    await client.typeText(app, "目录😀".repeat(9), { foreground: false });
    await until(s => s.text.includes(`value="${"目录😀".repeat(9)}"`), "Unicode input was lost or split across a surrogate pair");
  });
  await check("scroll targets the cached element's window, not the previously selected window", async () => {
    const before = await state();
    const rows = s => [...s.text.matchAll(/Secondary row (\d+)/g)].map(m => Number(m[1]));
    const original = rows(before);
    assert.ok(original.length > 0, "Secondary scroll contents were not visible in AX");
    await client.scroll(app, index(before, 'scrollArea "Secondary list"'), "down", 1);
    await until(s => JSON.stringify(rows(s)) !== JSON.stringify(original), "Scrolling the second window did not change its visible content");
  });
  await client.click(app, index(await state(), 'button "Choose test directory"'), { foreground: false });
  await until(s => /sheet/.test(s.text), "Open panel did not appear");
  if (process.env.ONEACT_NATIVE_DEBUG) console.log("OPEN PANEL\n" + (await state()).text);
  await check("open panel exposes visible directory children", async () => {
    await until(s => s.text.includes("visible-child-folder"), "AXBrowser did not expose visible-child-folder");
  });
  await check("Cmd+Shift+G, paste and Return work in a native open panel", async () => {
    await client.pressKey(app, "super+shift+g", { foreground: false });
    // Modal-only AX output shows just the innermost sheet (Go to Folder), not the Open panel behind it.
    await until(s => /sheet[^\n]*id="GoToWindow"/.test(s.text) && /textField.*\(focused\)/.test(s.text), "Go to Folder did not open");
    if (process.env.ONEACT_NATIVE_DEBUG) console.log("GO TO\n" + (await state()).text);
    await client.paste(app, target, { foreground: false });
    if (process.env.ONEACT_NATIVE_DEBUG) console.log("PASTED\n" + (await state()).text);
    await client.pressKey(app, "Return", { foreground: false });
    await until(s => !/id="GoToWindow"/.test(s.text) && /^\s*sheet\b/m.test(s.text), "Go to Folder did not close");
    if (process.env.ONEACT_NATIVE_DEBUG) console.log("AFTER GO TO\n" + (await state()).text);
    await client.click(app, index(await state(), 'button "Select test directory"'), { foreground: false });
    await until(s => s.text.includes(`Selected: ${fs.realpathSync(target)}`), "The panel did not select the intended directory");
  });
  await check("target application never became foreground during any operation", async () => {
    assert.ok(!fs.readFileSync(activationLog, "utf8").split("\n").includes(String(fixturePID)), "Background fixture was activated");
  });
  await check("desktop guard observed a visible host throughout the test", async () => {
    assert.equal(fs.existsSync(failurePath), false);
    const coverage = JSON.parse(fs.readFileSync(failurePath + ".coverage.json", "utf8"));
    assert.ok(coverage.validSamples >= 32, "Observer did not gather enough valid samples");
    assert.equal(coverage.missingSamples, 0, "Host visibility had unobserved gaps");
    assert.ok(Date.now() / 1000 - coverage.updatedAt < 1, "Observer heartbeat is stale");
    console.log(`  Observed ${coverage.validSamples} valid desktop samples`);
  });
} finally {
  await client.request("shutdown").catch(() => {});
  client.close();
  if (fixturePID) { try { process.kill(fixturePID); } catch {} }
  proc.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
