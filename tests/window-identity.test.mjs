import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("AX/CG window identity distinguishes maximized windows and refuses ambiguity", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "1act-window-test-"));
  try {
    execFileSync("swiftc", ["-parse-as-library", "native/mac/Sources/WindowIdentity.swift", "tests/fixtures/WindowIdentityRegression.swift", "-o", path.join(tmp, "test")], { cwd: root, stdio: "pipe" });
    execFileSync(path.join(tmp, "test"), [], { stdio: "pipe" });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
