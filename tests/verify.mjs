import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BrowserRuntime } from "../src/browser-runtime.mjs";
import { INSTALLED_APP_DIR, MacComputerUseClient } from "../src/mac-client.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.resolve(__dirname, "../bin/1act.mjs");
const TEST_RUNTIME = fs.mkdtempSync(path.join(os.tmpdir(), "1act-test-"));
const TEST_EXT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "1act-ext-watch-"));

let TEST_EXT_PORT = 18999;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function runCli(args, envExtra = {}) {
  const { stdout } = await execFileAsync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ONEACT_RUNTIME_DIR: TEST_RUNTIME,
      ONEACT_EXT_PORT: String(TEST_EXT_PORT),
      ONEACT_EXTENSION_DIR: TEST_EXT_DIR,
      ONEACT_NO_HUD: "1",
      ONEACT_MAC_STDIO: "1",
      ...envExtra,
    },
    timeout: 60_000,
  });
  return stdout;
}

async function runCliAllowError(args, envExtra = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        ONEACT_RUNTIME_DIR: TEST_RUNTIME,
        ONEACT_EXT_PORT: String(TEST_EXT_PORT),
        ONEACT_EXTENSION_DIR: TEST_EXT_DIR,
        ONEACT_NO_HUD: "1",
        ONEACT_MAC_STDIO: "1",
        ...envExtra,
      },
      timeout: 60_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: err.code ?? 1,
      stdout: err.stdout || "",
      stderr: err.stderr || err.message || "",
    };
  }
}

/**
 * Minimal zero-dependency RFC 6455 WebSocket client (masked client frames)
 * to simulate the 1Act Chrome Extension in automated tests.
 */
function encodeMaskedClientTextFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function parseServerWsFrames(buffer) {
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
      for (let i = 0; i < payloadLen; i++) payload[i] = buffer[pos + i] ^ mask[i & 3];
    } else {
      payload = buffer.subarray(pos, pos + payloadLen);
    }
    frames.push({ opcode, payload });
    offset = pos + payloadLen;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

function connectMockExtension(port) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const key = crypto.randomBytes(16).toString("base64");
    const rpcs = [];
    const events = [];
    const eventWaiters = [];
    const mockTabs = new Map();
    let nextTabId = 500;
    let upgraded = false;
    let buf = Buffer.alloc(0);

    const sendJson = (obj) => {
      if (!socket.destroyed) socket.write(encodeMaskedClientTextFrame(JSON.stringify(obj)));
    };

    const waitForEvent = (eventName, timeoutMs = 5000) => {
      const existing = events.find((e) => e.event === eventName);
      if (existing) return Promise.resolve(existing);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`Timed out waiting for event "${eventName}"`)), timeoutMs);
        eventWaiters.push({
          eventName,
          resolve: (ev) => {
            clearTimeout(timer);
            res(ev);
          },
        });
      });
    };

    const handleRpc = (method, params) => {
      rpcs.push({ method, params });
      switch (method) {
        case "createTab": {
          const providerTabId = nextTabId++;
          const tab = {
            id: `chrome-tab-${providerTabId}`,
            providerTabId,
            windowId: 1,
            title: "Mock Chrome Page",
            url: params.url || "about:blank",
            sessionName: params.sessionName || "1Act",
            marked: null,
          };
          mockTabs.set(providerTabId, tab);
          return tab;
        }
        case "getTabMeta": {
          const t = mockTabs.get(Number(params.providerTabId));
          return t || { id: `chrome-tab-${params.providerTabId}`, providerTabId: Number(params.providerTabId), title: "Mock Chrome Page", url: "https://example.com/" };
        }
        case "listTabs":
          return [...mockTabs.values()];
        case "markTab": {
          const t = mockTabs.get(Number(params.providerTabId));
          if (t) t.marked = params.kind;
          return { ok: true };
        }
        case "nameSession":
          return { ok: true };
        case "focusTab":
          return { ok: true, focused: Number(params.providerTabId) };
        case "closeTab":
          mockTabs.delete(Number(params.providerTabId));
          return { ok: true };
        case "turnEnded":
          return { ok: true, closedTabIds: [] };
        case "captureScreenshot":
          return { data: Buffer.from("fake-jpeg").toString("base64"), format: params.format || "jpeg" };
        case "cdp": {
          if (params.cdpMethod === "Accessibility.getFullAXTree") {
            return {
              nodes: [
                { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3"] },
                { nodeId: "2", backendDOMNodeId: 101, role: { value: "heading" }, name: { value: "Mock Chrome Heading" }, childIds: [] },
                { nodeId: "3", backendDOMNodeId: 102, role: { value: "button" }, name: { value: "Mock Action" }, childIds: [] },
              ],
            };
          }
          return {};
        }
        default:
          return { ok: true };
      }
    };

    socket.on("connect", () => {
      socket.write(
        "GET / HTTP/1.1\r\n" +
          `Host: 127.0.0.1:${port}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${key}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      );
    });

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const headerEnd = buf.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const headerStr = buf.subarray(0, headerEnd).toString("utf8");
        if (!headerStr.includes("101 Switching Protocols")) {
          reject(new Error(`Unexpected WebSocket upgrade response: ${headerStr}`));
          return;
        }
        upgraded = true;
        buf = buf.subarray(headerEnd + 4);
        sendJson({ event: "hello", data: { extensionId: "mock-1act-ext", version: "1.0.0" } });
        resolve({
          rpcs,
          events,
          waitForEvent,
          clearEvents: () => {
            events.length = 0;
          },
          close: () =>
            new Promise((done) => {
              if (socket.destroyed) return done();
              socket.once("close", done);
              socket.destroy();
            }),
        });
      }

      if (upgraded && buf.length > 0) {
        const { frames, remaining } = parseServerWsFrames(buf);
        buf = remaining;
        for (const f of frames) {
          if (f.opcode !== 0x1) continue;
          const msg = JSON.parse(f.payload.toString("utf8"));
          if (msg.event) {
            events.push(msg);
            for (let i = eventWaiters.length - 1; i >= 0; i--) {
              if (eventWaiters[i].eventName === msg.event) {
                const w = eventWaiters.splice(i, 1)[0];
                w.resolve(msg);
              }
            }
          } else if (msg.id && msg.method) {
            try {
              const result = handleRpc(msg.method, msg.params || {});
              sendJson({ id: msg.id, result });
            } catch (err) {
              sendJson({ id: msg.id, error: err.message });
            }
          }
        }
      }
    });

    socket.on("error", (err) => {
      if (!upgraded) reject(err);
    });
  });
}

function startTestHttpServer() {
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>1Act Demo App</title></head>
<body>
  <h1>Task Board</h1>
  <label for="task-input">New task</label>
  <input id="task-input" aria-label="New task" placeholder="Enter task name" />
  <button id="add-btn">Add Task</button>
  <label><input id="urgent-cb" type="checkbox" /> Mark urgent</label>
  <div id="status" role="status">Ready</div>
  <ul id="list">
    <li>Initial Item 1</li>
    <li>Initial Item 2</li>
    <li>Initial Item 3</li>
    <li>Initial Item 4</li>
    <li>Initial Item 5</li>
  </ul>
  <script>
    const input = document.getElementById("task-input");
    const btn = document.getElementById("add-btn");
    const cb = document.getElementById("urgent-cb");
    const list = document.getElementById("list");
    const status = document.getElementById("status");
    btn.addEventListener("click", () => {
      const text = input.value.trim();
      if (!text) return;
      const li = document.createElement("li");
      li.textContent = (cb.checked ? "[URGENT] " : "") + text;
      list.appendChild(li);
      status.textContent = "Added: " + text;
      input.value = "";
    });
  </script>
</body>
</html>`;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function testPipFocusWiringInProcess() {
  const port = await getFreePort();
  const focusCallbacks = [];
  let pipToggleCalled = 0;
  const fakeHud = {
    hudEnabled: false,
    onPipFocus(fn) {
      focusCallbacks.push(fn);
    },
    async pipToggleSize() {
      pipToggleCalled++;
    },
    async pipRemove() {},
  };

  const rt = new BrowserRuntime({
    hudClient: fakeHud,
    extensionBridgeOptions: { port, extensionDir: TEST_EXT_DIR, watch: false },
  });
  await new Promise((r) => setTimeout(r, 80));

  const mockExt = await connectMockExtension(port);
  await new Promise((r) => setTimeout(r, 60));

  try {
    const chromeTab = await rt.createTab("chrome", "https://example.com/", { sessionName: "🔎 PiP Focus" });
    assert.equal(chromeTab.browserId, "chrome");

    // Simulate PiP card click -> pip_focus event -> must fire focusTab on Chrome Extension!
    for (const cb of focusCallbacks) {
      await cb({ presentationId: chromeTab.presentationId });
    }
    assert.ok(
      mockExt.rpcs.some((r) => r.method === "focusTab" && r.params.providerTabId === chromeTab.providerTabId),
      "PiP click on Chrome card must send focusTab RPC to extension bridge"
    );

    // Simulate PiP card click on a headless IAB tab -> must invoke pipToggleSize() (200pt <-> 400pt)!
    const iabTab = await rt.createTab("iab", "about:blank", { visible: false });
    for (const cb of focusCallbacks) {
      await cb({ presentationId: iabTab.presentationId });
    }
    assert.equal(pipToggleCalled, 1, "PiP click on headless IAB card should toggle PiP size (200pt <-> 400pt)");
  } finally {
    await mockExt.close();
    await rt.closeAll();
  }
}

async function testMcpServer(testUrl) {
  const mcpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), "1act-mcp-"));
  const mcpExtPort = await getFreePort();
  const proc = spawn(process.execPath, [CLI, "mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      ONEACT_RUNTIME_DIR: mcpRuntime,
      ONEACT_EXT_PORT: String(mcpExtPort),
      ONEACT_EXTENSION_DIR: TEST_EXT_DIR,
      ONEACT_NO_HUD: "1",
      ONEACT_MAC_STDIO: "1",
    },
  });

  const rl = readline.createInterface({ input: proc.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const fn = pending.get(msg.id);
    if (fn) {
      pending.delete(msg.id);
      fn(msg);
    }
  });

  let nextId = 1;
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`MCP ${method} timed out`)), 30_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });

  try {
    const init = await call("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "test", version: "1" }, capabilities: {} });
    assert.equal(init.result.serverInfo.name, "1act-cua-repl");
    assert.equal(init.result.serverInfo.version, "1.0.0");

    const tools = await call("tools/list");
    const toolNames = tools.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, ["skills_list", "skills_describe", "skills_run", "js", "js_reset", "turn_ended"]);
    const skillList = await call('tools/call', { name: 'skills_list', arguments: {} });
    assert.deepEqual(JSON.parse(skillList.result.content[0].text).map(skill => skill.name), ['media.resolve', 'media.download', 'media.sites']);
    const description = await call('tools/call', { name: 'skills_describe', arguments: { name: 'media.download' } });
    assert.match(JSON.parse(description.result.content[0].text).policy, /downloadSetting/);
    const sites = await call('tools/call', { name: 'skills_run', arguments: { name: 'media.sites' } });
    assert.equal(JSON.parse(sites.result.content[0].text)[1].name, 'tiktok');
    const denied = await call('tools/call', { name: 'skills_run', arguments: { name: 'media.resolve', args: { url: [] } } });
    assert.equal(denied.result.isError, true);

    const openRes = await call("tools/call", {
      name: "js",
      arguments: {
        title: "Opening demo page",
        code: `let tab = await cua.createBrowserTab("iab", ${JSON.stringify(testUrl)}, { visible: false });`,
      },
    });
    assert.equal(openRes.result.isError, false);
    const openText = openRes.result.content.map((c) => c.text || "").join("\n");
    assert.match(openText, /Task Board/);
    assert.match(openText, /Add Task/);

    const shotRes = await call("tools/call", {
      name: "js",
      arguments: {
        title: "Taking screenshot",
        code: `await tab.getScreenshot();`,
      },
    });
    assert.equal(shotRes.result.isError, false);
    const imgBlock = shotRes.result.content.find((c) => c.type === "image");
    assert.ok(imgBlock, "MCP getScreenshot() should emit an image content block");
    assert.equal(imgBlock.mimeType, "image/png");
    assert.ok(imgBlock.data.length > 500, "PNG base64 should be non-trivial");

    console.log("  [PASS] MCP stdio server (initialize 1act-cua-repl v1.0.0, tools/list, persistent js, native image block)");
  } finally {
    proc.stdin.end();
    await new Promise((r) => proc.on("exit", r));
    fs.rmSync(mcpRuntime, { recursive: true, force: true });
  }
}

async function testUnixSocketServer() {
  const installedBin = path.join(INSTALLED_APP_DIR, "Contents", "MacOS", "1Act");
  assert.ok(fs.existsSync(installedBin), `Installed 1Act.app binary must exist at ${installedBin}`);

  // Verify AppIcon.icns, Info.plist (LSUIElement=false, com.1act.agent), and Chrome Extension PNG icons
  const icnsPath = path.join(INSTALLED_APP_DIR, "Contents", "Resources", "AppIcon.icns");
  assert.ok(fs.existsSync(icnsPath) && fs.statSync(icnsPath).size > 10_000, "1Act.app AppIcon.icns must exist and be non-trivial");
  const plistText = fs.readFileSync(path.join(INSTALLED_APP_DIR, "Contents", "Info.plist"), "utf8");
  assert.match(plistText, /<key>CFBundleIdentifier<\/key>\s*<string>com\.1act\.agent<\/string>/);
  assert.match(plistText, /<key>CFBundleIconFile<\/key>\s*<string>AppIcon<\/string>/);
  assert.match(plistText, /<key>LSUIElement<\/key>\s*<false\/>/);
  for (const sz of [16, 48, 128]) {
    const extIcon = path.join(ROOT, "extension", "icons", `icon${sz}.png`);
    assert.ok(fs.existsSync(extIcon) && fs.statSync(extIcon).size > 200, `Chrome extension icon${sz}.png must exist`);
  }

  // Keep socket path short (<104 bytes for macOS sockaddr_un)
  const tmpSock = path.join("/tmp", `1a-sock-${process.pid}-${crypto.randomBytes(4).toString("hex")}.sock`);
  const proc = spawn(installedBin, ["--socket", tmpSock, "--no-hud"], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrOut = "";
  proc.stderr.on("data", (c) => {
    stderrOut += c.toString("utf8");
  });

  const sendRawRpc = (sock, id, method, params = {}) =>
    new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`Socket RPC ${method} timed out`)), 10_000);
      const onData = (chunk) => {
        buf += chunk.toString("utf8");
        const idx = buf.indexOf("\n");
        if (idx !== -1) {
          clearTimeout(timer);
          sock.off("data", onData);
          resolve(JSON.parse(buf.slice(0, idx)));
        }
      };
      sock.on("data", onData);
      sock.write(JSON.stringify({ id, method, params }) + "\n");
    });

  try {
    // Wait for Unix socket to come up
    let rawSock = null;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`1Act.app socket server exited early (code=${proc.exitCode}): ${stderrOut}`);
      }
      if (fs.existsSync(tmpSock)) {
        try {
          rawSock = await new Promise((resolve, reject) => {
            const s = net.createConnection(tmpSock);
            s.once("connect", () => resolve(s));
            s.once("error", reject);
          });
          break;
        } catch {
          // keep polling
        }
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.ok(rawSock, `Timed out waiting for 1Act.app Unix socket at ${tmpSock}`);

    // Verify 0600 permissions
    const mode = fs.statSync(tmpSock).mode & 0o777;
    assert.equal(mode, 0o600, `Unix socket must have chmod 0600 (got 0${mode.toString(8)})`);

    // Verify ping, check_permissions, list_apps over raw Unix socket
    const pingResp = await sendRawRpc(rawSock, 1, "ping");
    assert.equal(pingResp.error, undefined);
    assert.equal(pingResp.result?.ok, true);
    assert.equal(pingResp.result?.bundleId, "com.1act.agent");
    assert.equal(pingResp.result?.socketPath, tmpSock);

    const permResp = await sendRawRpc(rawSock, 2, "check_permissions");
    assert.equal(permResp.error, undefined);
    assert.equal(typeof permResp.result?.accessibility, "boolean");
    assert.equal(typeof permResp.result?.screenRecording, "boolean");
    assert.equal(permResp.result?.bundleId, "com.1act.agent");

    const appsResp = await sendRawRpc(rawSock, 3, "list_apps");
    assert.equal(appsResp.error, undefined);
    assert.ok(Array.isArray(appsResp.result) && appsResp.result.length > 0);
    assert.ok(
      appsResp.result.some((a) => a.id === "com.apple.finder" || a.displayName === "Finder"),
      "Finder should be returned over Unix socket list_apps"
    );

    rawSock.destroy();

    // Verify MacComputerUseClient connects cleanly over Unix socket without spawning duplicates
    const client = new MacComputerUseClient({ socketPath: tmpSock, useStdio: false });
    client.hudEnabled = false;
    try {
      const perms = await client.checkPermissions();
      assert.equal(perms.bundleId, "com.1act.agent");
      const apps = await client.listApps();
      assert.ok(apps.length > 0);
      await client.shutdownServer();
    } finally {
      client.close();
    }

    // Confirm clean process exit and socket file cleanup
    const exited = await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve(true);
      const t = setTimeout(() => resolve(false), 4000);
      proc.once("exit", () => {
        clearTimeout(t);
        resolve(true);
      });
    });
    assert.ok(exited, "1Act.app socket server should exit cleanly after shutdown RPC");
    assert.equal(fs.existsSync(tmpSock), false, "Unix socket file must be unlinked cleanly on exit");

    console.log("  [PASS] Standalone ~/.1act/1Act.app bundle (AppIcon.icns, LSUIElement=false, ext icons, 0600 Unix socket, clean shutdown)");
  } finally {
    if (proc.exitCode === null) {
      proc.kill("SIGTERM");
      await new Promise((r) => proc.once("exit", r));
    }
    try {
      if (fs.existsSync(tmpSock)) fs.unlinkSync(tmpSock);
    } catch {
      // ignore
    }
  }
}

async function main() {
  TEST_EXT_PORT = await getFreePort();
  const { server, url } = await startTestHttpServer();
  try {
    console.log("Running 1Act end-to-end verification...\n");

    // 0. Standalone ~/.1act/1Act.app Unix Domain Socket server & bundle asset test
    await testUnixSocketServer();

    // 1. Doctor & Signed 1Act.app bundle identity + Chrome profile inspection
    const doctorOut = await runCli(["doctor"]);
    assert.match(doctorOut, /1act doctor/);
    assert.match(doctorOut, /com\.1act\.agent/);
    assert.match(doctorOut, /Chrome Profile Ext:/);
    console.log("  [PASS] CLI doctor check (signed 1Act.app bundle com.1act.agent + Chrome profile check)");

    // Test PiP stack RPC channel (show -> resize -> hide -> turnEnded)
    const hudTest = await runCli([
      "js",
      "await cua.hud.show(); await cua.hud.resize(240); await cua.hud.hide(); await cua.turnEnded(); nodeRepl.write('pip-stack-ok');",
    ]);
    assert.match(hudTest, /pip-stack-ok/);
    console.log("  [PASS] PiPStackWindow RPC bridge (show/resize/hide/turnEnded) verified");

    const appsJson = JSON.parse(await runCli(["js", "--json", "await cua.listApps();"]));
    assert.equal(appsJson.ok, true);
    const appsList = JSON.parse(appsJson.outputs.at(-1).text);
    assert.ok(Array.isArray(appsList) && appsList.length > 0, "Should discover macOS apps via Swift engine");
    assert.ok(appsList.some((a) => a.id === "com.apple.finder" || a.displayName === "Finder"), "Finder should be listed");
    console.log(`  [PASS] macOS Swift Computer Use engine discovered ${appsList.length} apps`);

    // Verify first-use documentation was auto-emitted
    assert.ok(
      appsJson.outputs.some((o) => o.text?.includes("Shared Target API")),
      "First cua call should auto-emit core documentation"
    );
    console.log("  [PASS] First-use progressive documentation auto-emitted");

    // 2. Strict Fail-Closed Chrome Extension Policy (ZERO silent headless fallback!)
    const browsersBefore = JSON.parse(await runCli(["js", "--json", "await cua.listBrowsers();"]));
    const browserListBefore = JSON.parse(browsersBefore.outputs.at(-1).text);
    const chromeEntryBefore = browserListBefore.find((b) => b.id === "chrome");
    assert.equal(chromeEntryBefore.available, false, "chrome.available must be false when extension disconnected");
    assert.ok(chromeEntryBefore.extensionPath, "chrome browser info must include extensionPath");
    assert.equal(chromeEntryBefore.bridgeUrl, `ws://127.0.0.1:${TEST_EXT_PORT}`);

    const failChrome = await runCliAllowError([
      "js",
      `await cua.createBrowserTab("chrome", ${JSON.stringify(url)});`,
    ]);
    assert.notEqual(failChrome.code, 0, "createBrowserTab('chrome') must fail closed when extension is disconnected");
    assert.match(failChrome.stderr, /chrome:\/\/extensions/);
    assert.match(failChrome.stderr, /Load unpacked/);

    const failDefault = await runCliAllowError([
      "js",
      `await cua.createBrowserTab(undefined, ${JSON.stringify(url)});`,
    ]);
    assert.notEqual(failDefault.code, 0, "Default browserId (omitted) must target 'chrome' and fail closed");
    assert.match(failDefault.stderr, /chrome:\/\/extensions/);

    const failListChrome = await runCliAllowError(["js", `await cua.listTabs({ browser: "chrome" });`]);
    assert.notEqual(failListChrome.code, 0, "listTabs({ browser: 'chrome' }) must fail closed when disconnected");

    const failGetChrome = await runCliAllowError(["js", `await cua.getTab("chrome-tab-1", { browser: "chrome" });`]);
    assert.notEqual(failGetChrome.code, 0, "getTab(..., { browser: 'chrome' }) must fail closed when disconnected");

    // Confirm ZERO headless Chromium tabs were silently launched!
    const tabsAfterFail = JSON.parse(await runCli(["js", "--json", "await cua.listTabs();"]));
    const openTabsAfterFail = JSON.parse(tabsAfterFail.outputs.at(-1).text);
    assert.equal(openTabsAfterFail.length, 0, "Fail-closed chrome attempt must NOT launch silent headless Chromium!");
    console.log("  [PASS] Strict fail-closed Chrome Extension policy (ZERO silent headless fallback)");

    // 3. Mock WebSocket Chrome Extension Bridge + RPC routing + Hot-Reload tests
    const mockExt = await connectMockExtension(TEST_EXT_PORT);
    await new Promise((r) => setTimeout(r, 80));

    try {
      const browsersConn = JSON.parse(await runCli(["js", "--json", "await cua.listBrowsers();"]));
      const chromeEntryConn = JSON.parse(browsersConn.outputs.at(-1).text).find((b) => b.id === "chrome");
      assert.equal(chromeEntryConn.available, true, "chrome.available must be true when extension is connected");

      const chromeOpenOut = await runCli([
        "js",
        `let ctab = await cua.createBrowserTab("chrome", ${JSON.stringify(url)}, { sessionName: "🔎 Mock Task" });
         await ctab.markDeliverable();
         let cbrowser = await cua.getBrowser({ id: "chrome" });
         await cbrowser.nameSession("🚀 Renamed Group");
         await ctab.focus();`,
      ]);
      assert.match(chromeOpenOut, /heading "Mock Chrome Heading"/);
      assert.match(chromeOpenOut, /button "Mock Action"/);
      assert.ok(
        mockExt.rpcs.some((r) => r.method === "createTab" && r.params.sessionName === "🔎 Mock Task"),
        "createBrowserTab('chrome') must route createTab via extension bridge"
      );
      assert.ok(
        mockExt.rpcs.some((r) => r.method === "markTab" && r.params.kind === "deliverable"),
        "markDeliverable() must route markTab via extension bridge"
      );
      assert.ok(
        mockExt.rpcs.some((r) => r.method === "nameSession" && r.params.name === "🚀 Renamed Group"),
        "nameSession() must route nameSession via extension bridge"
      );
      assert.ok(
        mockExt.rpcs.some((r) => r.method === "focusTab"),
        "focus() must route focusTab via extension bridge"
      );
      console.log("  [PASS] Chrome Extension Bridge RPC routing (createTab, markTab, nameSession, focusTab)");

      // 3b. Manual hot-reload via CLI `1act ext-reload`
      mockExt.clearEvents();
      const reloadOut = await runCli(["ext-reload"]);
      assert.match(reloadOut, /Triggered Chrome extension hot-reload/);
      const manualReloadEv = await mockExt.waitForEvent("reload_extension", 3000);
      assert.equal(manualReloadEv.data?.manual, true);
      console.log("  [PASS] Manual Chrome extension hot-reload (`1act ext-reload` -> reload_extension event)");

      // 3c. Automatic hot-reload via fs.watch on extension dir
      mockExt.clearEvents();
      fs.writeFileSync(path.join(TEST_EXT_DIR, "hot-test.js"), `// touched ${Date.now()}\n`, "utf8");
      const watchReloadEv = await mockExt.waitForEvent("reload_extension", 4000);
      assert.match(String(watchReloadEv.data?.changedFile || ""), /hot-test\.js/);
      console.log("  [PASS] Automatic Chrome extension hot-reload (fs.watch -> debounced reload_extension event)");
    } finally {
      await mockExt.close();
      await new Promise((r) => setTimeout(r, 80));
    }

    // 3d. Direct PiP focus event -> focusTab (Chrome) & pipToggleSize (headless IAB)
    await testPipFocusWiringInProcess();
    console.log("  [PASS] PiP card click wiring (Chrome -> focusTab; headless IAB -> 200↔400pt size toggle)");

    // Reset before explicit IAB tests
    await runCli(["reset"]);

    // 4. Explicit IAB Browser Use: open tab + persistent `let tab` across CLI calls
    const openOut = await runCli([
      "js",
      `let tab = await cua.createBrowserTab("iab", ${JSON.stringify(url)}, { visible: false });`,
    ]);
    assert.match(openOut, /heading "Task Board"/);
    assert.match(openOut, /textbox "New task"/);
    assert.match(openOut, /button "Add Task"/);
    console.log("  [PASS] Explicit IAB Browser Use CDP AX tree extraction with numeric element indices");

    // Extract element indices dynamically from AX text (just like an LLM does!)
    const inputIdx = Number(openOut.match(/\[(\d+)\] textbox "New task"/)?.[1]);
    const cbIdx = Number(openOut.match(/\[(\d+)\] checkbox "Mark urgent"/)?.[1]);
    const btnIdx = Number(openOut.match(/\[(\d+)\] button "Add Task"/)?.[1]);
    assert.ok(inputIdx && cbIdx && btnIdx, "Should parse element indices from AX output");

    // 5. Batch actions + AX Diff in ONE persistent REPL call using `tab` from previous CLI invocation!
    const diffOut = await runCli([
      "js",
      `await tab.setValue(${inputIdx}, "Automate with 1Act CUA");
       await tab.click(${cbIdx});
       await tab.click(${btnIdx});
       await tab.getAXState();`,
    ]);
    assert.match(diffOut, /\[AX Diff\]/);
    assert.match(diffOut, /\[URGENT\] Automate with 1Act CUA/);
    assert.match(diffOut, /Added: Automate with 1Act CUA/);
    console.log("  [PASS] Persistent CLI REPL variable (`tab`) + batched actions + AX Diffing");

    // 6. Unchanged state should report "[No accessibility tree changes]"
    const noChangeOut = await runCli(["js", "await tab.getAXState();"]);
    assert.match(noChangeOut, /\[No accessibility tree changes\]/);
    console.log("  [PASS] Unchanged AX state reports [No accessibility tree changes]");

    // 7. Screenshot emission
    const shotOut = await runCli(["js", "await tab.getScreenshot();"]);
    const pathMatch = shotOut.match(/\[Image emitted: ([^\s]+\.png)/);
    assert.ok(pathMatch && fs.existsSync(pathMatch[1]), "Screenshot PNG file should exist on disk");
    console.log("  [PASS] Browser screenshot emission -> PNG saved to disk");

    // 8. js_reset clears JS bindings WITHOUT closing open tabs
    const resetOut = await runCli(["reset"]);
    assert.match(resetOut, /reset/i);
    const tabsAfterReset = JSON.parse(await runCli(["js", "--json", "await cua.listTabs();"]));
    const tabList = JSON.parse(tabsAfterReset.outputs.at(-1).text);
    assert.equal(tabList.length, 1, "Open tab should survive js_reset");
    assert.equal(tabList[0].id, "tab-1");
    console.log("  [PASS] js_reset clears JS bindings while keeping open browser tabs alive");

    // 9. Re-bind existing tab by ID after reset & test markDeliverable + turn_ended cleanup
    const rebindOut = await runCli(["js", `let tab = await cua.getTab("tab-1"); await tab.markDeliverable();`]);
    assert.match(rebindOut, /Automate with 1Act CUA/);
    console.log("  [PASS] cua.getTab() rebinds existing tab after reset & markDeliverable()");

    await runCli(["turn-ended", "--close-unmarked"]);
    const tabsAfterTurnEnd = JSON.parse(await runCli(["js", "--json", "await cua.listTabs();"]));
    const remaining = JSON.parse(tabsAfterTurnEnd.outputs.at(-1).text);
    assert.equal(remaining.length, 1, "Deliverable-marked tab should survive turn_ended --close-unmarked");
    console.log("  [PASS] turn_ended preserves deliverable-marked tabs");

    // 10. MCP Server E2E
    await testMcpServer(url);

    console.log("\nAll end-to-end checks passed!");
  } finally {
    try {
      await runCli(["stop"]);
    } catch {
      // ignore
    }
    server.close();
    fs.rmSync(TEST_RUNTIME, { recursive: true, force: true });
    fs.rmSync(TEST_EXT_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
