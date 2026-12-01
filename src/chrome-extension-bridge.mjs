import { AsyncLocalStorage } from 'node:async_hooks';
export const browserSession = new AsyncLocalStorage();
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Source tree: <repo>/extension. Release app: the runtime lives in Contents/Resources/runtime and
// the extension Chrome loads is Contents/Resources/extension.
export const DEFAULT_EXTENSION_DIR = /\.app\/Contents\/Resources\/runtime\//.test(__dirname + "/")
  ? path.resolve(__dirname, "../../extension")
  : path.resolve(__dirname, "../extension");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const HOT_RELOAD_EXTS = new Set([".js", ".json", ".css", ".html"]);

/**
 * Minimal zero-dependency RFC 6455 WebSocket server on 127.0.0.1
 * for the 1Act MV3 Chrome Extension bridge.
 * Supports automatic hot-reload via fs.watch on extension/ + manual triggerReload().
 */
function encodeWsTextFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsPongFrame(payload = Buffer.alloc(0)) {
  const len = Math.min(payload.length, 125);
  const header = Buffer.from([0x8a, len]);
  return Buffer.concat([header, payload.subarray(0, len)]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = Boolean(b1 & 0x80);
    let payloadLen = b1 & 0x7f;
    let pos = offset + 2;

    if (payloadLen === 126) {
      if (buffer.length - pos < 2) break;
      payloadLen = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (payloadLen === 127) {
      if (buffer.length - pos < 8) break;
      payloadLen = Number(buffer.readBigUInt64BE(pos));
      pos += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (buffer.length - pos < maskLen + payloadLen) break;

    let payload;
    if (masked) {
      const mask = buffer.subarray(pos, pos + 4);
      pos += 4;
      payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[pos + i] ^ mask[i & 3];
      }
    } else {
      payload = buffer.subarray(pos, pos + payloadLen);
    }

    frames.push({ opcode, payload, fin: Boolean(b0 & 0x80) });
    offset = pos + payloadLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

function shouldReloadForFile(filename) {
  if (!filename) return false;
  const normalized = String(filename).replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    if (seg.startsWith(".") || seg === ".DS_Store") return false;
  }
  const ext = path.extname(segments[segments.length - 1]).toLowerCase();
  return HOT_RELOAD_EXTS.has(ext);
}

export class ChromeExtensionBridge {
  constructor({
    port = Number(process.env.ONEACT_EXT_PORT || 18923),
    extensionDir = process.env.ONEACT_EXTENSION_DIR || DEFAULT_EXTENSION_DIR,
    watch = true,
  } = {}) {
    this.port = port;
    this.extensionDir = path.resolve(extensionDir);
    this.watchEnabled = watch;
    this.server = null;
    this.clientSocket = null;
    this.extensionInfo = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Set();
    this.watcher = null;
    this._reloadDebounceTimer = null;
    this._helloWaiters = new Set();
    // Chrome suspends an idle MV3 service worker; after a daemon restart the extension only
    // reconnects when its keepalive alarm fires (Chrome clamps alarms to >= 30 s). When the
    // extension is known to be installed, calls wait this long for it instead of failing.
    this.reconnectGraceMs = Number(process.env.ONEACT_EXT_RECONNECT_GRACE_MS ?? 35_000);
    /** Set by the browser runtime: returns true when the extension is installed and enabled. */
    this.expectsReconnect = () => false;
  }

  /** Resolves true once the extension says hello, false after `timeoutMs`. */
  waitForConnection(timeoutMs) {
    if (this.isConnected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = (ok) => {
        clearTimeout(timer);
        this._helloWaiters.delete(waiter);
        resolve(ok);
      };
      const timer = setTimeout(() => waiter(false), timeoutMs);
      this._helloWaiters.add(waiter);
    });
  }

  get isConnected() {
    return Boolean(this.clientSocket && !this.clientSocket.destroyed && this.extensionInfo);
  }

  get bridgeUrl() {
    return `ws://127.0.0.1:${this.port}`;
  }

  onEvent(fn) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  sendEvent(event, data = {}) {
    if (!this.isConnected) return false;
    try {
      this.clientSocket.write(encodeWsTextFrame(JSON.stringify({ event, data })));
      return true;
    } catch {
      return false;
    }
  }

  triggerReload({ manual = true, changedFile = null } = {}) {
    const data = manual
      ? { manual: true, timestamp: Date.now() }
      : { changedFile, timestamp: Date.now() };
    const sent = this.sendEvent("reload_extension", data);
    return { sent, connected: this.isConnected, ...data };
  }

  _startWatcher() {
    if (!this.watchEnabled || this.watcher) return;
    if (!fs.existsSync(this.extensionDir)) return;
    try {
      this.watcher = fs.watch(this.extensionDir, { recursive: true }, (_eventType, filename) => {
        if (!shouldReloadForFile(filename)) return;
        const changedFile = String(filename);
        if (this._reloadDebounceTimer) clearTimeout(this._reloadDebounceTimer);
        this._reloadDebounceTimer = setTimeout(() => {
          this._reloadDebounceTimer = null;
          if (this.isConnected) {
            this.sendEvent("reload_extension", {
              changedFile,
              timestamp: Date.now(),
            });
          }
        }, 250);
        this._reloadDebounceTimer.unref?.();
      });
      this.watcher.on("error", () => {
        // ignore transient watcher errors
      });
      this.watcher.unref?.();
    } catch {
      // fs.watch may not be supported in restricted environments
      this.watcher = null;
    }
  }

  start() {
    if (this.server) return;
    const server = http.createServer(async (_req, res) => {
      if (_req.url === '/user-scripts/setup') {
        if (_req.method !== 'POST' || _req.headers.origin || _req.headers['content-type'] !== 'application/json') {
          res.writeHead(403); res.end(); return;
        }
        try {
          const result = await this.call('userScriptsOpenSettings');
          res.writeHead(200, {'content-type':'application/json'});res.end(JSON.stringify(result));
        } catch (error) { res.writeHead(503); res.end(JSON.stringify({error:error.message})); }
        return;
      }
      let userScripts = null;
      if (this.isConnected) {
        try { userScripts = await this.call('userScriptsStatus', {}, {timeoutMs: 500}); } catch {}
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          connected: this.isConnected,
          extension: this.extensionInfo,
          userScripts,
          extensionDir: this.extensionDir,
          bridgeUrl: this.bridgeUrl,
        })
      );
    });

    server.on("upgrade", (req, socket) => {
      const key = req.headers["sec-websocket-key"];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );

      if (this.clientSocket && !this.clientSocket.destroyed) {
        this.clientSocket.destroy();
      }
      this.clientSocket = socket;
      this.extensionInfo = null;

      let buf = Buffer.alloc(0);
      let fragments = [];
      let fragmentBytes = 0;
      socket.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, remaining } = parseWsFrames(buf);
        buf = remaining;
        for (const frame of frames) {
          if (frame.opcode === 0x8) {
            socket.end();
            return;
          }
          if (frame.opcode === 0x9) {
            socket.write(encodeWsPongFrame(frame.payload));
            continue;
          }
          if (frame.opcode === 0x1 || frame.opcode === 0x0) {
            // Browser WebSockets fragment large screenshot messages. Parse JSON
            // only after FIN; control frames (ping/close) may occur in between.
            if ((frame.opcode === 0x0 && fragments.length === 0) || (frame.opcode === 0x1 && fragments.length > 0)) {
              socket.destroy();
              return;
            }
            fragments.push(frame.payload);
            fragmentBytes += frame.payload.length;
            if (fragmentBytes > 64 * 1024 * 1024) { socket.destroy(); return; }
            if (frame.fin) {
              this._handleMessage(Buffer.concat(fragments, fragmentBytes).toString("utf8"));
              fragments = [];
              fragmentBytes = 0;
            }
          }
        }
      });

      const cleanup = () => {
        if (this.clientSocket === socket) {
          this.clientSocket = null;
          this.extensionInfo = null;
          for (const [, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error("Chrome extension disconnected."));
          }
          this.pending.clear();
        }
      };

      socket.on("close", cleanup);
      socket.on("error", cleanup);
    });

    server.on("error", () => {
      // Port already in use (e.g. another test instance) — degrade gracefully
      this.server = null;
    });

    server.listen(this.port, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object" && addr.port) {
        this.port = addr.port;
      }
    });
    server.unref?.();
    this.server = server;
    this._startWatcher();
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.event) {
      if (msg.event === "hello") {
        this.extensionInfo = msg.data || {};
        for (const waiter of [...this._helloWaiters]) waiter(true);
      }
      if (['userscripts_available','userscripts_status'].includes(msg.event) && this.extensionInfo) {
        this.extensionInfo.userScripts = msg.data;
      }
      for (const fn of this.eventListeners) {
        try {
          fn(msg.event, msg.data || {});
        } catch {
          // ignore
        }
      }
      return;
    }

    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) {
      entry.reject(new Error(msg.error));
    } else {
      entry.resolve(msg.result);
    }
  }

  async call(method, params = {}, options = {}) {
    params = {sessionId: browserSession.getStore() || "default", turnIdleMinutes: Number(process.env.ONEACT_TURN_IDLE_MINUTES || 10), ...params};
    if (!this.isConnected && this.reconnectGraceMs > 0) {
      let expected = false;
      try {
        expected = Boolean(this.expectsReconnect());
      } catch {
        expected = false;
      }
      if (expected) await this.waitForConnection(this.reconnectGraceMs);
    }
    return this._callConnected(method, params, options);
  }

  _callConnected(method, params = {}, { timeoutMs = 20_000 } = {}) {
    if (!this.isConnected) {
      return Promise.reject(
        new Error(
          `Cannot communicate with the 1Act Chrome Extension (${this.bridgeUrl}). To control your real Chrome browser without silent headless fallback: 1) Open chrome://extensions in Google Chrome, 2) Enable "Developer mode", 3) Click "Load unpacked" and select ${this.extensionDir} (supports automatic hot-reload).`
        )
      );
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome extension RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.clientSocket.write(encodeWsTextFrame(JSON.stringify({ id, method, params })));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    if (this._reloadDebounceTimer) {
      clearTimeout(this._reloadDebounceTimer);
      this._reloadDebounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
    if (this.clientSocket && !this.clientSocket.destroyed) {
      this.clientSocket.destroy();
    }
    this.clientSocket = null;
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
