#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installAgentIntegrations } from "../src/agent-integration.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ASSETS_ICON_SRC = path.join(ROOT, "assets/icon-source.png");
const EXT_ICONS_DIR = path.join(ROOT, "extension/icons");
const SOURCES_DIR = path.join(ROOT, "native/mac/Sources");
const APP_DIR = path.join(ROOT, "native/mac/1Act.app");
const CONTENTS_DIR = path.join(APP_DIR, "Contents");
const MACOS_DIR = path.join(CONTENTS_DIR, "MacOS");
const RESOURCES_DIR = path.join(CONTENTS_DIR, "Resources");
const BIN_PATH = path.join(MACOS_DIR, "1Act");
const ICNS_PATH = path.join(RESOURCES_DIR, "AppIcon.icns");
const INSTALLED_ROOT = path.join(os.homedir(), ".1act");
const INSTALLED_APP_DIR = path.join(INSTALLED_ROOT, "1Act.app");
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
// Monotonic build number for macOS (major*10000 + minor*100 + patch).
const BUILD_NUMBER = String(PKG_VERSION.split(".").map(Number).reduce((n, v, i) => n + v * [10000, 100, 1][i], 0));

function detectSigningIdentity() {
  if (process.env.ONEACT_SIGN_IDENTITY) {
    return process.env.ONEACT_SIGN_IDENTITY;
  }
  try {
    const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
    });
    const lines = out.split("\n");
    const devId = lines.find((l) => l.includes("Developer ID Application:"));
    if (devId) {
      const m = devId.match(/"([^"]+)"/);
      if (m) return m[1];
    }
    const appleDev = lines.find((l) => l.includes("Apple Development:"));
    if (appleDev) {
      const m = appleDev.match(/"([^"]+)"/);
      if (m) return m[1];
    }
  } catch {
    // ignore if security CLI unavailable
  }
  return "-";
}

function writeInfoPlist() {
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>1Act</string>
  <key>CFBundleExecutable</key>
  <string>1Act</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.1act.agent</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>1Act</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${PKG_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${BUILD_NUMBER}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <false/>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAccessibilityUsageDescription</key>
  <string>1Act reads accessibility trees and interacts with macOS apps in the background for AI automation.</string>
  <key>NSScreenCaptureUsageDescription</key>
  <string>1Act streams background app windows into a floating PiP thumbnail and captures screenshots when requested.</string>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(CONTENTS_DIR, "Info.plist"), plist, "utf8");
}

function generateIcons() {
  if (!fs.existsSync(ASSETS_ICON_SRC)) {
    throw new Error(`Missing source icon at ${ASSETS_ICON_SRC}`);
  }

  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  fs.mkdirSync(EXT_ICONS_DIR, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "1act-icons-"));
  const swiftScriptPath = path.join(tmpDir, "render_icons.swift");
  const macMasterPng = path.join(tmpDir, "AppIcon-1024.png");
  const iconsetDir = path.join(tmpDir, "AppIcon.iconset");
  fs.mkdirSync(iconsetDir, { recursive: true });

  const swiftHelper = `import Cocoa
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 4 else {
  fputs("Usage: render_icons.swift <srcPng> <macMasterPng> <extIconsDir>\\n", stderr)
  exit(1)
}

let srcPath = CommandLine.arguments[1]
let macOutPath = CommandLine.arguments[2]
let extIconsDir = CommandLine.arguments[3]

guard let srcImg = NSImage(contentsOfFile: srcPath),
      let srcCG = srcImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load source icon: \\(srcPath)\\n", stderr)
  exit(1)
}

func makeContext(size: Int) -> CGContext {
  let cs = CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
  guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: cs,
    bitmapInfo: bitmapInfo.rawValue
  ) else {
    fputs("Failed to create CGContext\\n", stderr)
    exit(1)
  }
  ctx.interpolationQuality = .high
  ctx.setAllowsAntialiasing(true)
  ctx.setShouldAntialias(true)
  return ctx
}

func writePng(_ cgImage: CGImage, to path: String) {
  let rep = NSBitmapImageRep(cgImage: cgImage)
  rep.size = NSSize(width: cgImage.width, height: cgImage.height)
  guard let data = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG: \\(path)\\n", stderr)
    exit(1)
  }
  do {
    try data.write(to: URL(fileURLWithPath: path))
  } catch {
    fputs("Failed to write PNG \\(path): \\(error)\\n", stderr)
    exit(1)
  }
}

// 1. macOS Big Sur / Sequoia HIG squircle Dock icon (1024x1024 canvas, 824x824 rounded rect, ~185px radius, subtle drop shadow)
do {
  let canvas = 1024
  let ctx = makeContext(size: canvas)
  let inset: CGFloat = 100.0
  let side: CGFloat = 824.0
  let radius: CGFloat = 185.0
  let rect = CGRect(x: inset, y: inset, width: side, height: side)
  let squircle = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

  // Drop shadow behind squircle
  ctx.saveGState()
  ctx.setShadow(
    offset: CGSize(width: 0, height: -14),
    blur: 24,
    color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.28)
  )
  ctx.addPath(squircle)
  ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1.0))
  ctx.fillPath()
  ctx.restoreGState()

  // Clipped icon artwork
  ctx.saveGState()
  ctx.addPath(squircle)
  ctx.clip()
  ctx.draw(srcCG, in: rect)
  ctx.restoreGState()

  // Subtle top inner rim highlight for crisp macOS Dock appearance
  ctx.saveGState()
  ctx.addPath(squircle)
  ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.14))
  ctx.setLineWidth(2.0)
  ctx.strokePath()
  ctx.restoreGState()

  guard let outCG = ctx.makeImage() else {
    fputs("Failed to finalize macOS icon\\n", stderr)
    exit(1)
  }
  writePng(outCG, to: macOutPath)
}

// 2. Chrome Extension rounded PNG icons (16, 48, 128)
for sz in [16, 48, 128] {
  let ctx = makeContext(size: sz)
  let f = CGFloat(sz)
  let pad: CGFloat = sz >= 48 ? round(f * 0.03) : 0.0
  let rect = CGRect(x: pad, y: pad, width: f - pad * 2.0, height: f - pad * 2.0)
  let radius = rect.width * 0.22
  let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
  ctx.addPath(path)
  ctx.clip()
  ctx.draw(srcCG, in: rect)
  guard let outCG = ctx.makeImage() else {
    fputs("Failed to finalize extension icon \\(sz)\\n", stderr)
    exit(1)
  }
  let outFile = (extIconsDir as NSString).appendingPathComponent("icon\\(sz).png")
  writePng(outCG, to: outFile)
}
`;

  try {
    fs.writeFileSync(swiftScriptPath, swiftHelper, "utf8");
    console.log("Generating macOS squircle AppIcon.icns & Chrome Extension PNG icons...");
    execFileSync("swift", [swiftScriptPath, ASSETS_ICON_SRC, macMasterPng, EXT_ICONS_DIR], {
      stdio: "inherit",
    });

    const iconsetSizes = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024],
    ];

    for (const [name, px] of iconsetSizes) {
      const dest = path.join(iconsetDir, name);
      if (px === 1024) {
        fs.copyFileSync(macMasterPng, dest);
      } else {
        execFileSync("sips", ["-z", String(px), String(px), macMasterPng, "--out", dest], {
          stdio: "ignore",
        });
      }
    }

    execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", ICNS_PATH], { stdio: "inherit" });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const swiftFiles = fs
    .readdirSync(SOURCES_DIR)
    .filter((f) => f.endsWith(".swift"))
    .sort()
    .map((f) => path.join(SOURCES_DIR, f));

  fs.mkdirSync(MACOS_DIR, { recursive: true });
  fs.mkdirSync(RESOURCES_DIR, { recursive: true });
  writeInfoPlist();
  generateIcons();
  fs.cpSync(path.join(ROOT, "extension"), path.join(RESOURCES_DIR, "extension"), { recursive: true, force: true });
  // Bundled agent skill: the app links ~/.1act/agent-skill/1act here on every launch (like ego lite).
  fs.rmSync(path.join(RESOURCES_DIR, "agent-skill"), { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, "agent-skill"), path.join(RESOURCES_DIR, "agent-skill"), { recursive: true, force: true });

  console.log(`Compiling ${swiftFiles.length} Swift source files into 1Act.app...`);
  execFileSync(
    "swiftc",
    [
      "-O",
      "-parse-as-library",
      "-framework", "Cocoa",
      "-framework", "ApplicationServices",
      "-framework", "CoreGraphics",
      "-framework", "ScreenCaptureKit",
      "-framework", "QuartzCore",
      "-framework", "VideoToolbox",
      "-framework", "CoreMedia",
      ...swiftFiles,
      "-o", BIN_PATH,
    ],
    { stdio: "inherit" }
  );

  // Clean up legacy CodexUse bundles/files if present
  for (const legacy of [
    path.join(ROOT, "native/mac/main.swift"),
    path.join(ROOT, "native/mac/codexuse-mac"),
    path.join(ROOT, "native/mac/CodexUse.app"),
    path.join(os.homedir(), ".codexuse", "CodexUse.app"),
  ]) {
    if (fs.existsSync(legacy)) {
      fs.rmSync(legacy, { recursive: true, force: true });
    }
  }

  const identity = detectSigningIdentity();
  const codesignArgs = ["--force", "--deep"];
  if (identity !== "-") {
    codesignArgs.push("--options", "runtime");
  }
  codesignArgs.push("--sign", identity, APP_DIR);

  console.log(`Signing 1Act.app with identity: ${identity}`);
  execFileSync("codesign", codesignArgs, { stdio: "inherit" });

  // `npm run release` only needs the built bundle; it embeds the runtime, re-signs and notarizes.
  if (process.env.ONEACT_BUILD_ONLY === "1") {
    console.log(`Built (not installed): ${APP_DIR}`);
    return;
  }

  // Sync signed app bundle to ~/.1act/1Act.app using ditto to preserve code signature & xattrs
  fs.mkdirSync(INSTALLED_ROOT, { recursive: true });
  fs.rmSync(INSTALLED_APP_DIR, { recursive: true, force: true });
  execFileSync("ditto", [APP_DIR, INSTALLED_APP_DIR], { stdio: "inherit" });

  // Stable CLI entry point (~/.1act/bin/1act) so prompts and other agents never depend on PATH.
  const cliDir = path.join(INSTALLED_ROOT, "bin");
  const cliPath = path.join(cliDir, "1act");
  fs.mkdirSync(cliDir, { recursive: true });
  const shQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(
    cliPath,
    [
      "#!/bin/sh",
      "# Generated by scripts/build-mac.mjs",
      `NODE=${shQuote(process.execPath)}`,
      '[ -x "$NODE" ] || NODE="$(command -v node)"',
      `exec "$NODE" ${shQuote(path.join(ROOT, "bin", "1act.mjs"))} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 }
  );
  fs.chmodSync(cliPath, 0o755);

  // Make 1Act discoverable by the user's own agents (PATH + bootstrap skill in their skill folders).
  for (const r of installAgentIntegrations({ oneActRoot: INSTALLED_ROOT })) console.log(`  Agent integration: ${r.item} — ${r.status}${r.path ? ` (${r.path})` : ""}`);

  // Verify BOTH app bundles strictly
  execFileSync("codesign", ["--verify", "--deep", "--strict", APP_DIR], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", INSTALLED_APP_DIR], { stdio: "inherit" });

  console.log(`Built, signed & verified:`);
  console.log(`  App Icon:         ${ICNS_PATH}`);
  console.log(`  Extension Icons:  ${EXT_ICONS_DIR}`);
  console.log(`  Repo bundle:      ${APP_DIR}`);
  console.log(`  Installed bundle: ${INSTALLED_APP_DIR}`);
  console.log(`  CLI entry point:  ${path.join(INSTALLED_ROOT, "bin", "1act")}`);
}

main();
