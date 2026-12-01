import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { callerProcessChain } from "./presentation-host.mjs";
import { browserSession } from "./chrome-extension-bridge.mjs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_APP_DIR = path.resolve(__dirname, "../native/mac/1Act.app");
export const INSTALLED_APP_DIR = path.join(os.homedir(), ".1act", "1Act.app");

// Release builds run this code from inside the app (1Act.app/Contents/Resources/runtime/src):
// that app is the one to talk to.
export const BUNDLED_APP_DIR = (() => {
  const m = __dirname.match(/^(.*?\.app)\/Contents\/Resources\/runtime\//);
  return m ? m[1] : null;
})();

function appBinaryPath(appDir) {
  return path.join(appDir, "Contents", "MacOS", "1Act");
}

export function resolveMacAppBundle() {
  if (BUNDLED_APP_DIR && fs.existsSync(appBinaryPath(BUNDLED_APP_DIR))) return BUNDLED_APP_DIR;
  if (fs.existsSync(appBinaryPath(INSTALLED_APP_DIR))) return INSTALLED_APP_DIR;
  if (fs.existsSync(appBinaryPath(REPO_APP_DIR))) return REPO_APP_DIR;
  return INSTALLED_APP_DIR;
}

export function ensureInstalledAppBundle() {
  if (BUNDLED_APP_DIR && fs.existsSync(appBinaryPath(BUNDLED_APP_DIR))) return BUNDLED_APP_DIR;
  if (fs.existsSync(appBinaryPath(INSTALLED_APP_DIR))) {
    return INSTALLED_APP_DIR;
  }
  if (fs.existsSync(appBinaryPath(REPO_APP_DIR))) {
    fs.mkdirSync(path.dirname(INSTALLED_APP_DIR), { recursive: true });
    fs.rmSync(INSTALLED_APP_DIR, { recursive: true, force: true });
    execFileSync("ditto", [REPO_APP_DIR, INSTALLED_APP_DIR], { stdio: "ignore" });
    return INSTALLED_APP_DIR;
  }
  throw new Error(
    `1Act.app not found at ${INSTALLED_APP_DIR} or ${REPO_APP_DIR}. Run "npm run build" first.`
  );
}

export function resolveMacBinary() {
  if (BUNDLED_APP_DIR && fs.existsSync(appBinaryPath(BUNDLED_APP_DIR))) return appBinaryPath(BUNDLED_APP_DIR);
  const installedBin = appBinaryPath(INSTALLED_APP_DIR);
  if (fs.existsSync(installedBin)) return installedBin;
  const repoBin = appBinaryPath(REPO_APP_DIR);
  if (fs.existsSync(repoBin)) return repoBin;
  return installedBin;
}

export function getDefaultMacSocketPath(runtimeDir) {
  const dir = runtimeDir || process.env.ONEACT_RUNTIME_DIR || path.join(os.homedir(), ".1act", "runtime");
  return path.join(dir, "mac.sock");
}

function tryConnectSocket(socketPath, timeoutMs = 500) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(socketPath)) {
      reject(new Error(`Socket not found: ${socketPath}`));
      return;
    }
    const sock = net.createConnection(socketPath);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error(`Connect timed out for ${socketPath}`));
    }, timeoutMs);

    sock.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    });
  });
}

export class MacComputerUseClient {
  constructor({ binaryPath, appPath, socketPath, runtimeDir, useStdio } = {}) {
    this.useStdio = useStdio ?? process.env.ONEACT_MAC_STDIO === "1";
    this.binaryPath = binaryPath || resolveMacBinary();
    this.appPath = appPath || null;
    this.runtimeDir =
      runtimeDir || process.env.ONEACT_RUNTIME_DIR || path.join(os.homedir(), ".1act", "runtime");
    this.socketPath = socketPath || getDefaultMacSocketPath(this.runtimeDir);

    this.proc = null;
    this.rl = null;
    this.socket = null;
    this.socketBuffer = "";
    this.socketReady = false;
    this._connectPromise = null;

    this.nextId = 1;
    this.pending = new Map();
    this.stderrChunks = [];
    this.cancelled = false;
    this.cancelListeners = new Set();
    this.pipFocusListeners = new Set();
    this.hudEnabled = process.env.ONEACT_NO_HUD !== "1" && process.platform === "darwin";
  }

  get isConnected() {
    if (this.useStdio) {
      return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);
    }
    return Boolean(this.socket && !this.socket.destroyed && this.socketReady);
  }

  onCancel(listener) {
    this.cancelListeners.add(listener);
    return () => this.cancelListeners.delete(listener);
  }

  onPipFocus(listener) {
    this.pipFocusListeners.add(listener);
    return () => this.pipFocusListeners.delete(listener);
  }

  checkNotCancelled() {
    if (this.cancelled) {
      throw new Error("Session cancelled by user (Esc).");
    }
  }

  async clearCancelled() {
    this.cancelled = false;
    if (this.isConnected) {
      await this.request("clear_cancelled", {}, { timeoutMs: 3000 }).catch(() => {});
    }
  }

  _handleIncomingLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    // Handle unsolicited event notifications (Esc cancel & PiP card click-to-focus)
    if (msg.event) {
      if (msg.event === "user_cancelled") {
        this.cancelled = true;
        for (const fn of this.cancelListeners) {
          try { fn(msg.data || {}); } catch { /* ignore */ }
        }
      } else if (msg.event === "pip_focus") {
        for (const fn of this.pipFocusListeners) {
          try { fn(msg.data || {}); } catch { /* ignore */ }
        }
      }
      return;
    }

    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) {
      const err = new Error(msg.error.message || "MacComputerUse RPC error");
      err.code = msg.error.code;
      entry.reject(err);
    } else {
      entry.resolve(msg.result);
    }
  }

  _rejectAllPending(errMsg) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(errMsg));
    }
    this.pending.clear();
  }

  _ensureStdioStarted() {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return;
    }
    this.binaryPath = this.binaryPath || resolveMacBinary();
    if (!fs.existsSync(this.binaryPath)) {
      this.binaryPath = resolveMacBinary();
    }
    if (!fs.existsSync(this.binaryPath)) {
      throw new Error(
        `macOS native app missing at ${this.binaryPath}. Run "npm run build" first.`
      );
    }

    const args = ["--stdio"];
    if (!this.hudEnabled) args.push("--no-hud");

    const proc = spawn(this.binaryPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    this.proc = proc;
    this.stderrChunks = [];

    proc.stderr.on("data", (chunk) => {
      this.stderrChunks.push(chunk.toString("utf8"));
      if (this.stderrChunks.length > 20) this.stderrChunks.shift();
    });

    this.rl = readline.createInterface({ input: proc.stdout });
    this.rl.on("line", (line) => this._handleIncomingLine(line));

    proc.on("exit", (code, signal) => {
      const errMsg = `1Act.app helper exited (code=${code}, signal=${signal})${
        this.stderrChunks.length ? `: ${this.stderrChunks.join("").trim()}` : ""
      }`;
      this._rejectAllPending(errMsg);
      this.proc = null;
    });
  }

  _attachSocket(sock) {
    this.socket = sock;
    this.socketBuffer = "";
    this.socketReady = true;

    sock.setEncoding("utf8");
    sock.on("data", (chunk) => {
      this.socketBuffer += chunk;
      let idx;
      while ((idx = this.socketBuffer.indexOf("\n")) !== -1) {
        const line = this.socketBuffer.slice(0, idx);
        this.socketBuffer = this.socketBuffer.slice(idx + 1);
        this._handleIncomingLine(line);
      }
    });

    const handleDisconnect = (reason) => {
      if (this.socket === sock) {
        this.socket = null;
        this.socketReady = false;
        this._rejectAllPending(reason);
      }
    };

    sock.on("error", (err) => handleDisconnect(`1Act.app socket error: ${err.message}`));
    sock.on("close", () => handleDisconnect("1Act.app socket closed"));
  }

  _writeRawRequest(method, params = {}, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`1Act.app request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });

      const payload = JSON.stringify({ id, method, params }) + "\n";
      const targetStream = this.useStdio ? this.proc?.stdin : this.socket;
      if (!targetStream) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("1Act.app transport is not connected"));
        return;
      }
      targetStream.write(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async _connectSocketOrLaunch() {
    // 1. Try connecting directly to an already-running 1Act.app Unix socket
    let sock = null;
    try {
      sock = await tryConnectSocket(this.socketPath, 500);
    } catch {
      sock = null;
    }

    // 2. If not reachable, launch signed 1Act.app via macOS LaunchServices (`open -g -n -a`)
    //    so macOS TCC attributes Accessibility & Screen Recording directly to 1Act.app!
    if (!sock) {
      const bundlePath = this.appPath || resolveMacAppBundle();
      if (!fs.existsSync(appBinaryPath(bundlePath))) {
        throw new Error(
          `macOS native app missing at ${bundlePath}. Run "npm run build" first.`
        );
      }

      fs.mkdirSync(path.dirname(this.socketPath), { recursive: true });
      const launchArgs = ["-g", "-n", "-a", bundlePath, "--args", "--socket", this.socketPath];
      if (!this.hudEnabled) {
        launchArgs.push("--no-hud");
      }

      const launcher = spawn("/usr/bin/open", launchArgs, {
        detached: true,
        stdio: "ignore",
      });
      launcher.unref();

      const deadline = Date.now() + 6000;
      let lastErr = null;
      while (Date.now() < deadline) {
        try {
          sock = await tryConnectSocket(this.socketPath, 400);
          break;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }

      if (!sock) {
        throw new Error(
          `Failed to connect to 1Act.app Unix socket at ${this.socketPath} within 6s${
            lastErr ? ` (${lastErr.message})` : ""
          }.`
        );
      }
    }

    this._attachSocket(sock);

    // 3. Handshake via `ping`
    try {
      await this._writeRawRequest("ping", {}, 4000);
    } catch (err) {
      if (this.socket === sock) {
        this.socket.destroy();
        this.socket = null;
        this.socketReady = false;
      }
      throw err;
    }
  }

  async ensureConnected() {
    if (this.useStdio) {
      this._ensureStdioStarted();
      return;
    }
    if (this.socket && !this.socket.destroyed && this.socketReady) {
      return;
    }
    if (!this._connectPromise) {
      this._connectPromise = this._connectSocketOrLaunch().finally(() => {
        this._connectPromise = null;
      });
    }
    await this._connectPromise;
  }

  async request(method, params = {}, { timeoutMs = 30_000 } = {}) {
    await this.ensureConnected();
    // Tag the calling agent's session so the native side can scope per-agent state (app cards).
    const session = browserSession.getStore();
    return this._writeRawRequest(method, session ? { ...params, _session: session } : params, timeoutMs);
  }

  // MARK: Native Permission Onboarding Wizard

  async showSetup({ bridgeUrl, extensionDir, verifyImmediately } = {}) {
    const params = {};
    if (bridgeUrl) params.bridgeUrl = String(bridgeUrl);
    if (extensionDir) params.extensionDir = String(extensionDir);
    if (verifyImmediately !== undefined) params.verifyImmediately = Boolean(verifyImmediately);
    return this.request("show_setup", params, { timeoutMs: 10_000 });
  }

  async shutdownServer() {
    if (!this.isConnected) return;
    await this.request("shutdown", {}, { timeoutMs: 3000 }).catch(() => {});
  }

  // MARK: Multi-Card PiP Stack Bridge (PIPStackWindow)

  async pipUpsert({ presentationId, mode = "browser", title = "1Act", base64, pid } = {}) {
    if (!this.hudEnabled) return;
    await this.request(
      "pip_upsert",
      { presentationId, mode, title, ...(base64 ? { base64 } : {}), ...(pid ? { pid } : {}) },
      { timeoutMs: 3000 }
    ).catch(() => {});
  }

  /** Live frame for an existing card; never reorders or reopens cards. */
  async pipFrame({ presentationId, base64 } = {}) {
    if (!this.hudEnabled || !presentationId || !base64) return;
    await this.request("pip_frame", { presentationId, base64 }, { timeoutMs: 2000 }).catch(() => {});
  }

  async pipCursor({ presentationId, nx, ny, click = false } = {}) {
    if (!this.hudEnabled) return;
    await this.request(
      "pip_cursor",
      { presentationId, nx: Number(nx), ny: Number(ny), click: Boolean(click) },
      { timeoutMs: 2000 }
    ).catch(() => {});
  }

  async pipRemove(presentationId) {
    if (!this.hudEnabled || !presentationId) return;
    if (!(await this._connectIfRunning())) return;
    await this.request("pip_remove", { presentationId }, { timeoutMs: 2000 }).catch(() => {});
  }

  async pipComplete(presentationId) {
    if (!this.hudEnabled || !presentationId) return;
    if (!(await this._connectIfRunning())) return;
    await this.request("pip_complete", { presentationId }, { timeoutMs: 2000 }).catch(() => {});
  }

  async autoAttachHost(candidatePids = callerProcessChain()) {
    if (!this.hudEnabled || !candidatePids.length) return false;
    return this.request("pip_auto_attach_host", { candidatePids }, { timeoutMs: 3000 }).catch(() => false);
  }

  async pipShow() {
    if (!this.hudEnabled) return;
    await this.request("pip_show", {}, { timeoutMs: 2000 }).catch(() => {});
  }

  async pipHide() {
    if (!this.hudEnabled) return;
    if (!this.isConnected) return;
    await this.request("pip_hide", {}, { timeoutMs: 2000 }).catch(() => {});
  }

  async pipResize(maxDisplaySize) {
    if (!this.hudEnabled) return;
    await this.request("pip_resize", { maxDisplaySize: Number(maxDisplaySize) }, { timeoutMs: 2000 }).catch(() => {});
  }

  async pipToggleSize() {
    if (!this.hudEnabled) return;
    await this.request("pip_toggle_size", {}, { timeoutMs: 2000 }).catch(() => {});
  }

  /// Connect to an already-running native service without launching one. Lifecycle signals
  /// (turn end, completion) must reach a running service even right after a daemon restart, but
  /// must not start 1Act just to clean up previews that cannot exist.
  async _connectIfRunning() {
    if (this.isConnected) return true;
    if (this.useStdio) return false;
    if (!fs.existsSync(this.socketPath)) return false;
    try {
      const probe = await tryConnectSocket(this.socketPath, 500);
      probe.destroy();
    } catch {
      return false;
    }
    try {
      await this.ensureConnected();
      return this.isConnected;
    } catch {
      return false;
    }
  }

  async turnEnded({ status = "completed" } = {}) {
    if (!(await this._connectIfRunning())) return;
    await this.request("turn_ended", { status }, { timeoutMs: 3000 }).catch(() => {});
  }

  // MARK: macOS Computer Use RPCs

  async checkPermissions() {
    return this.request("check_permissions");
  }

  async listApps() {
    return this.request("list_apps");
  }

  async launchApp(app, activate = false) {
    return this.request("launch_app", { app, activate });
  }

  async getAppState(app, { includeScreenshot = false, screenshotPath } = {}) {
    this.checkNotCancelled();
    return this.request("get_app_state", {
      app,
      includeScreenshot,
      ...(screenshotPath ? { screenshotPath } : {}),
    });
  }

  async click(app, target, options = {}) {
    this.checkNotCancelled();
    const params = {
      app,
      mouseButton: options.mouseButton ?? "left",
      clickCount: options.clickCount ?? 1,
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    };
    if (Array.isArray(target)) {
      params.x = Number(target[0]);
      params.y = Number(target[1]);
    } else if (Number.isInteger(target)) {
      params.elementIndex = target;
    } else {
      throw new TypeError("click target must be an elementIndex integer or [x, y] coordinate pair");
    }
    if (options.key !== undefined) params.key = String(options.key);
    if (options.durationMs !== undefined) params.durationMs = Number(options.durationMs);
    return this.request("click", params);
  }

  async drag(app, from, to, options = {}) {
    this.checkNotCancelled();
    return this.request("drag", {
      app,
      fromX: Number(from[0]),
      fromY: Number(from[1]),
      toX: Number(to[0]),
      toY: Number(to[1]),
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    });
  }

  async scroll(app, target, direction, pages = 1, options = {}) {
    this.checkNotCancelled();
    if (typeof pages === "object") {
      throw new Error("macOS scroll accepts pages (number), not pixels.");
    }
    const params = {
      app,
      direction: String(direction),
      pages: Number(pages),
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    };
    if (Array.isArray(target)) {
      params.x = Number(target[0]);
      params.y = Number(target[1]);
    } else if (Number.isInteger(target)) {
      params.elementIndex = target;
    } else {
      throw new TypeError("scroll target must be an elementIndex or [x, y]");
    }
    return this.request("scroll", params);
  }

  async setValue(app, elementIndex, value) {
    this.checkNotCancelled();
    return this.request("set_value", { app, elementIndex, value: String(value) });
  }

  async selectText(app, elementIndex, text, options = {}) {
    this.checkNotCancelled();
    const params = { app, elementIndex, text: String(text) };
    if (options.prefix !== undefined) params.prefix = String(options.prefix);
    if (options.suffix !== undefined) params.suffix = String(options.suffix);
    if (options.selectionType !== undefined) params.selectionType = String(options.selectionType);
    return this.request("select_text", params);
  }

  async performSecondaryAction(app, elementIndex, action) {
    this.checkNotCancelled();
    return this.request("perform_secondary_action", {
      app,
      elementIndex,
      action: String(action),
    });
  }

  async pressKey(app, key, options = {}) {
    this.checkNotCancelled();
    const params = {
      app,
      key: String(key),
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    };
    if (options.durationMs !== undefined) params.durationMs = Number(options.durationMs);
    return this.request("press_key", params);
  }

  async typeText(app, text, options = {}) {
    this.checkNotCancelled();
    return this.request("type_text", {
      app,
      text: String(text),
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    });
  }

  async paste(app, text, options = {}) {
    this.checkNotCancelled();
    return this.request("paste", {
      app,
      text: String(text),
      format: options.format ?? "text",
      foreground: Boolean(options.foreground || process.env.ONEACT_FOREGROUND === "1"),
    });
  }

  close() {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
    this.socket = null;
    this.socketReady = false;
  }
}
