#!/usr/bin/env node
// Builds a self-contained, Developer ID signed and Apple-notarized 1Act DMG:
//   dist/1Act-<version>-<arch>.dmg
// The app embeds the official Node.js runtime and the 1Act JS runtime (Contents/Resources/runtime),
// so users need neither Xcode nor Node. On launch it installs ~/.1act/bin/1act and links the agent
// skill (see native/mac/Sources/AgentIntegration.swift).
//
// Usage: npm run release [-- --skip-notarize]
// Env:   ONEACT_NOTARY_PROFILE  notarytool keychain profile (default: backlight-notary)
//        ONEACT_NODE_VERSION    Node.js version to embed (default: latest v24 LTS)
//        ONEACT_SIGN_IDENTITY   codesign identity (default: the "Developer ID Application" one)
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const CACHE = path.join(os.homedir(), ".cache", "1act-release");
const BUILT_APP = path.join(ROOT, "native/mac/1Act.app");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const skipNotarize = process.argv.includes("--skip-notarize");
const notaryProfile = process.env.ONEACT_NOTARY_PROFILE || "backlight-notary";

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });
const log = (msg) => console.log(`\n==> ${msg}`);

function signingIdentity() {
  if (process.env.ONEACT_SIGN_IDENTITY) return process.env.ONEACT_SIGN_IDENTITY;
  const m = out("security", ["find-identity", "-v", "-p", "codesigning"]).match(/"(Developer ID Application: [^"]+)"/);
  if (!m) throw new Error("No 'Developer ID Application' identity in the keychain (needed for a public release).");
  return m[1];
}

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Official Node.js build (only links system libraries, unlike Homebrew's node). */
async function officialNode() {
  let ver = process.env.ONEACT_NODE_VERSION;
  if (!ver) {
    const index = JSON.parse((await fetchBuffer("https://nodejs.org/dist/index.json")).toString());
    ver = index.find((r) => r.lts && r.version.startsWith("v24."))?.version;
    if (!ver) throw new Error("Could not find a Node.js v24 LTS release");
  }
  if (!ver.startsWith("v")) ver = "v" + ver;
  const name = `node-${ver}-darwin-${arch}`;
  const dir = path.join(CACHE, name);
  const bin = path.join(dir, "bin", "node");
  if (fs.existsSync(bin)) return { ver, bin };
  fs.mkdirSync(CACHE, { recursive: true });
  log(`Downloading ${name}`);
  const [tarball, sums] = await Promise.all([
    fetchBuffer(`https://nodejs.org/dist/${ver}/${name}.tar.gz`),
    fetchBuffer(`https://nodejs.org/dist/${ver}/SHASUMS256.txt`),
  ]);
  const want = sums.toString().split("\n").find((l) => l.endsWith(`  ${name}.tar.gz`))?.split(/\s+/)[0];
  const got = crypto.createHash("sha256").update(tarball).digest("hex");
  if (!want || want !== got) throw new Error(`Checksum mismatch for ${name}.tar.gz`);
  const tgz = path.join(CACHE, `${name}.tar.gz`);
  fs.writeFileSync(tgz, tarball);
  run("tar", ["-xzf", tgz, "-C", CACHE]);
  return { ver, bin };
}

function copyRuntime(app, nodeBin) {
  const rt = path.join(app, "Contents", "Resources", "runtime");
  fs.rmSync(rt, { recursive: true, force: true });
  fs.mkdirSync(rt, { recursive: true });
  for (const dir of ["bin", "src", "extension"]) fs.cpSync(path.join(ROOT, dir), path.join(rt, dir), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  fs.writeFileSync(path.join(rt, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, type: pkg.type, dependencies: pkg.dependencies }, null, 2));
  // Production dependencies only (playwright-core is pure JS).
  run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: rt });
  fs.copyFileSync(nodeBin, path.join(rt, "node"));
  fs.chmodSync(path.join(rt, "node"), 0o755);
  // Docs the CLI points agents to.
  fs.mkdirSync(path.join(rt, "docs"), { recursive: true });
  for (const f of ["dynamic-skills.md", "demo-video.md", "tab-lifecycle.md"]) {
    const src = path.join(ROOT, "docs", f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(rt, "docs", f));
  }
  return rt;
}

function sign(app, identity) {
  const rt = path.join(app, "Contents", "Resources", "runtime");
  // V8 needs JIT under the hardened runtime.
  const ent = path.join(os.tmpdir(), "1act-node.entitlements");
  fs.writeFileSync(ent, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
</dict></plist>
`);
  const base = ["--force", "--timestamp", "--options", "runtime", "--sign", identity];
  // Every Mach-O inside the bundle must be signed by us (notarization rejects anything else).
  const machos = out("find", [rt, "-type", "f", "-perm", "+111"]).split("\n").filter(Boolean)
    .filter((f) => out("file", ["-b", f]).includes("Mach-O"));
  for (const f of machos) run("codesign", [...base, ...(f.endsWith("/runtime/node") ? ["--entitlements", ent] : []), f]);
  run("codesign", [...base, app]);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
}

function makeDmg(app, identity) {
  const dmg = path.join(DIST, `1Act-${version}-${arch}.dmg`);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "1act-dmg-"));
  run("ditto", [app, path.join(stage, "1Act.app")]);
  fs.symlinkSync("/Applications", path.join(stage, "Applications"));
  fs.rmSync(dmg, { force: true });
  run("hdiutil", ["create", "-volname", "1Act", "-srcfolder", stage, "-ov", "-format", "UDZO", dmg]);
  fs.rmSync(stage, { recursive: true, force: true });
  run("codesign", ["--force", "--timestamp", "--sign", identity, dmg]);
  return dmg;
}

async function main() {
  const identity = signingIdentity();
  log(`Release 1Act ${version} (${arch}) signed by ${identity}`);

  log("Building the native app");
  run("node", [path.join(ROOT, "scripts/build-mac.mjs")], { env: { ...process.env, ONEACT_BUILD_ONLY: "1", ONEACT_SIGN_IDENTITY: identity } });

  const node = await officialNode();
  log(`Embedding Node ${node.ver} and the 1Act runtime`);
  fs.mkdirSync(DIST, { recursive: true });
  const app = path.join(DIST, "1Act.app");
  fs.rmSync(app, { recursive: true, force: true });
  run("ditto", [BUILT_APP, app]);
  const rt = copyRuntime(app, node.bin);
  // Smoke test the embedded runtime before signing.
  run(path.join(rt, "node"), [path.join(rt, "bin", "1act.mjs"), "--help"], { stdio: "ignore" });

  log("Signing");
  sign(app, identity);

  log("Creating the DMG");
  const dmg = makeDmg(app, identity);

  if (skipNotarize) {
    log(`Done (not notarized): ${dmg}`);
    return;
  }
  log(`Notarizing with keychain profile "${notaryProfile}" (usually a few minutes)`);
  run("xcrun", ["notarytool", "submit", dmg, "--keychain-profile", notaryProfile, "--wait"]);
  run("xcrun", ["stapler", "staple", dmg]);
  run("xcrun", ["stapler", "validate", dmg]);
  run("spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=2", dmg]);
  const sha = crypto.createHash("sha256").update(fs.readFileSync(dmg)).digest("hex");
  fs.writeFileSync(dmg + ".sha256", `${sha}  ${path.basename(dmg)}\n`);
  // Stable name for "releases/latest/download/1Act-<arch>.dmg" (used by the skill's install.sh).
  fs.copyFileSync(dmg, path.join(DIST, `1Act-${arch}.dmg`));
  log(`Done: ${dmg}\n    sha256 ${sha}`);
}

main().catch((e) => { console.error(`\nrelease failed: ${e.message}`); process.exit(1); });
