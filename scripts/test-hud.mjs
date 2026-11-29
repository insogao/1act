import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "1act-ui-test-"));
try {
  const binary = path.join(tmp, "hud-regression");
  execFileSync("swiftc", ["-parse-as-library", "native/mac/Sources/HudOverlay.swift", "native/mac/Sources/ScreenCapture.swift", "tests/fixtures/HudRegression.swift", "-o", binary], { cwd: root, stdio: "inherit" });
  execFileSync(binary, [], { timeout: 10000, stdio: "inherit" });
  const router = path.join(tmp, "host-router-regression");
  execFileSync("swiftc", ["-parse-as-library", "native/mac/Sources/HudOverlay.swift", "native/mac/Sources/ScreenCapture.swift", "native/mac/Sources/PIPHostRouter.swift", "tests/fixtures/HostRouterRegression.swift", "-o", router], { cwd: root, stdio: "inherit" });
  execFileSync(router, [], { timeout: 10000, stdio: "inherit", env: { ...process.env, ONEACT_PREVIEW_HOST_BOUND: "1" } });
  execFileSync(router, ["--global"], { timeout: 10000, stdio: "inherit", env: { ...process.env, ONEACT_PREVIEW_HOST_BOUND: "" } });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
