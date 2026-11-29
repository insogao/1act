#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { skillCli } from "../src/skill-cli.mjs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRuntimeDir, getSocketPath } from "../src/daemon.mjs";
import { CORE_DOCUMENTATION } from "../src/instructions.mjs";
import { ensureInstalledAppBundle, resolveMacAppBundle } from "../src/mac-client.mjs";
import { runMcpServer } from "../src/mcp-server.mjs";
import { callerProcessChain } from "../src/presentation-host.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_SCRIPT = path.resolve(__dirname, "../src/daemon.mjs");

function sendDaemonRpc(sockPath, method, params = {}, timeoutMs = 130_000) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(sockPath);
    let buffer = "";
    let settled = false;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      if (err) reject(err);
      else resolve(val);
    };

    let timer;
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(new Error(`Daemon RPC "${method}" timed out after ${ms}ms`));
      }, ms);
    };
    arm(timeoutMs);

    client.on("connect", () => {
      client.write(JSON.stringify({ id: 1, method, params: { ...callerSession(), ...params } }) + "\n");
    });

    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (err) {
          finish(err);
          return;
        }
        if (msg.event === "queued") {
          // Queue time does not count against the execution timeout.
          const h = msg.holder;
          console.error(
            `[1act] busy: ${h ? `another agent (${h.label}) has been using 1Act for ${Math.round(h.runningMs / 1000)}s` : "other agents are ahead"}; ` +
              `you are #${msg.position} in the queue. Waiting up to ${Math.round(msg.queueTimeoutMs / 1000)}s — do not retry, your call will run automatically.`
          );
          arm(msg.queueTimeoutMs + timeoutMs + 5_000);
          continue;
        }
        if (msg.event === "started") {
          console.error(`[1act] 1Act is free; running now (waited ${(msg.waitedMs / 1000).toFixed(1)}s).`);
          arm(timeoutMs);
          continue;
        }
        finish(null, msg);
        return;
      }
    });

    client.on("error", (err) => finish(err));
    client.on("close", () => finish(new Error("Daemon connection closed before response")));
  });
}

const SESSION_SKIP = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "login", "env", "node", "timeout", "sudo", "script", "xargs", "npx", "npm", "1act"]);
let cachedSession = null;

// Identifies the calling agent: ONEACT_SESSION if set, else the nearest ancestor that is not a
// shell or Node wrapper (e.g. the `claude` / `codex` process of one agent thread).
function callerSession() {
  if (cachedSession) return cachedSession;
  if (process.env.ONEACT_SESSION) {
    cachedSession = { session: process.env.ONEACT_SESSION, label: process.env.ONEACT_SESSION };
    return cachedSession;
  }
  cachedSession = { session: "default", label: "default" };
  try {
    const pids = callerProcessChain();
    const out = execFileSync("/bin/ps", ["-o", "pid=,comm=", "-p", pids.join(",")], { encoding: "utf8", timeout: 1000 });
    const names = new Map(
      out
        .trim()
        .split("\n")
        .map((l) => l.trim().match(/^(\d+)\s+(.*)$/))
        .filter(Boolean)
        .map((m) => [Number(m[1]), path.basename(m[2])])
    );
    for (const pid of pids) {
      const name = names.get(pid);
      if (name && !SESSION_SKIP.has(name.replace(/^-/, ""))) {
        cachedSession = { session: `${name}:${pid}`, label: `${name} pid ${pid}` };
        break;
      }
    }
  } catch {
    // Sandboxed agent shells (e.g. WorkBuddy) cannot run ps: let the daemon resolve the caller
    // from our parent pid instead of merging every such agent into "default".
    cachedSession = { session: "default", label: "default", sessionPid: process.ppid };
  }
  return cachedSession;
}

async function ensureDaemonRunning() {
  const runtimeDir = getRuntimeDir();
  const sockPath = getSocketPath(runtimeDir);

  try {
    await sendDaemonRpc(sockPath, "ping", {}, 1000);
    return sockPath;
  } catch {
    // Spawn detached background daemon
    fs.mkdirSync(runtimeDir, { recursive: true });
    const logPath = path.join(runtimeDir, "daemon.log");
    const logFd = fs.openSync(logPath, "a");
    const child = spawn(process.execPath, [DAEMON_SCRIPT], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, ONEACT_RUNTIME_DIR: runtimeDir },
    });
    child.unref();
    fs.closeSync(logFd);

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        await sendDaemonRpc(sockPath, "ping", {}, 500);
        return sockPath;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw new Error(`Failed to start 1Act daemon. Check ${logPath}`);
  }
}

function printReplResult(res, { json = false } = {}) {
  if (json) {
    // Omit huge base64 strings unless requested
    const cleaned = {
      ...res,
      outputs: (res.outputs || []).map((o) =>
        o.type === "image"
          ? { type: "image", mimeType: o.mimeType, filePath: o.filePath, byteLength: o.byteLength }
          : o
      ),
    };
    console.log(JSON.stringify(cleaned, null, 2));
    return;
  }

  for (const item of res.outputs || []) {
    if (item.type === "text") {
      console.log(item.text);
    } else if (item.type === "image") {
      const kb = (item.byteLength / 1024).toFixed(1);
      console.log(`[Image emitted: ${item.filePath} (${item.mimeType}, ${kb} KB)]`);
    }
  }

  if (res.returnValue !== undefined && (!res.outputs || res.outputs.length === 0)) {
    console.log(res.returnValue);
  }

  if (!res.ok) {
    console.error(`Error: ${res.error}`);
    process.exitCode = 1;
  }
}

function readStdinAll() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function printHelp() {
  console.log(`1act — Unified Computer Use & Browser Use runtime (cua_repl)

Usage:
  1act skill new --site <name>  Create a live skill; also link/install/publish/list/versions/rollback/pause/resume/run/test/logs/remove
  1act docs                 Print the full cua API reference (read this first)
  1act agents [install]     Show/install 1Act for your AI tools (PATH + skill in Claude/Codex/WorkBuddy…)
  1act js '<code>'          Execute JavaScript in the persistent cua_repl daemon
  1act js -                 Read JavaScript from stdin (great for multiline blocks)
  1act js --file <path>     Execute a JavaScript file in the persistent session
  1act reset                Reset this agent's JS bindings without closing open tabs/apps (js_reset)
  1act status               Show whether 1Act is busy, who holds it and who is queued
  1act turn-ended           Trigger turn_ended cleanup (PiP completion & optional tab cleanup)
  1act ext-reload           Hot-reload the connected 1Act Chrome Extension (safe idle reload)
  1act stop                 Stop background daemon and close managed browsers
  1act mcp                  Run MCP stdio (JS tools + skills_list/describe/run)
  1act setup                Open the native macOS graphical Permission & Connection Wizard
  1act doctor               Check macOS permissions, 1Act.app signing, and Chrome Extension status
  1act demo                 Run a live visual demo (background browser + PiP thumbnail + virtual cursor)
  1act state                Shortcut for \`await cua.getState()\`
  1act apps                 Shortcut for \`await cua.listApps()\`
  1act browsers             Shortcut for \`await cua.listBrowsers()\`
  1act tabs                 Shortcut for \`await cua.listTabs()\`
  1act prompt               Print an agent prompt snippet to give any CLI AI this capability

Options:
  --json                    Output structured JSON (for js/state/apps/browsers/tabs/doctor/ext-reload)
  --timeout <ms>            Execution timeout in ms (default: 120000)

Examples:
  1act js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });'
  1act js 'await tab.click(2); await tab.getAXState();'
  1act js 'let app = await cua.getApp("Calculator");'
  1act js 'await app.click(5); await app.getAXState();'`);
}

function printAgentPrompt() {
  console.log(`# Using 1act (Unified Computer Use & Browser Use CLI)

You have access to a persistent JavaScript UI automation REPL via the \`1act\` CLI.
Variables (\`let\` / \`const\`) persist across separate \`1act js\` calls!

Run code via:
\`\`\`bash
1act js 'let tab = await cua.createBrowserTab("chrome", "https://example.com", { sessionName: "🔎 Task" });'
1act js 'await tab.click(2); await tab.getAXState();'
\`\`\`
For multiline code, pipe via stdin:
\`\`\`bash
1act js - <<'EOF'
let app = await cua.getApp("Notes");
await app.click(3);
await app.paste("Hello from AI!");
await app.getAXState();
EOF
\`\`\`
Reset bindings without closing tabs/apps: \`1act reset\`.
Hot-reload Chrome extension during debugging: \`1act ext-reload\`.

${CORE_DOCUMENTATION}`);
}

async function runVisualDemo(sockPath) {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>1Act Live PiP Demo</title>
  <style>
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
    body { margin: 0; padding: 36px; background: linear-gradient(135deg, #0f172a, #1e293b); color: #f8fafc; min-height: 100vh; }
    .card { max-width: 720px; margin: 0 auto; background: rgba(30, 41, 59, 0.9); border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 8px; font-size: 28px; color: #38bdf8; }
    p { color: #cbd5e1; margin: 0 0 20px; }
    .row { display: flex; gap: 12px; margin-bottom: 16px; }
    input[type="text"] { flex: 1; padding: 12px 14px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 16px; }
    button { padding: 12px 20px; border-radius: 10px; border: none; background: #0284c7; color: #fff; font-weight: 600; font-size: 15px; cursor: pointer; }
    button:hover { background: #0ea5e9; }
    label { display: inline-flex; align-items: center; gap: 8px; font-size: 15px; color: #e2e8f0; margin-bottom: 16px; cursor: pointer; }
    ul { list-style: none; padding: 0; margin: 16px 0 0; display: grid; gap: 10px; }
    li { padding: 12px 14px; border-radius: 10px; background: rgba(15, 23, 42, 0.85); border: 1px solid #334155; font-size: 15px; }
    .status { margin-top: 16px; padding: 10px 14px; border-radius: 8px; background: rgba(56, 189, 248, 0.14); color: #7dd3fc; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <h1>1Act Background Demo</h1>
    <p>Running silently in background — watch the PiP thumbnail &amp; animated software cursor!</p>
    <div class="row">
      <input id="task" type="text" aria-label="Task title" placeholder="Type a task..." />
      <button id="add">Add Task</button>
    </div>
    <label><input id="priority" type="checkbox" /> High priority</label>
    <div id="status" class="status" role="status">Waiting for AI actions...</div>
    <ul id="items">
      <li>1. Open background browser without stealing focus</li>
      <li>2. Stream live thumbnail to floating PiP HUD</li>
    </ul>
  </div>
  <script>
    const input = document.getElementById("task");
    const btn = document.getElementById("add");
    const cb = document.getElementById("priority");
    const items = document.getElementById("items");
    const status = document.getElementById("status");
    btn.addEventListener("click", () => {
      const val = input.value.trim();
      if (!val) return;
      const li = document.createElement("li");
      li.textContent = (items.children.length + 1) + ". " + (cb.checked ? "[HIGH] " : "") + val;
      items.appendChild(li);
      status.textContent = "Added: " + val;
      input.value = "";
    });
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/`;

  console.log("Starting 1Act live visual demo (press Esc at any time to cancel)...");
  console.log("Notice: NO browser window pops to foreground — look at the bottom-right PiP HUD!\n");

  try {
    const code = `
let tab = await cua.createBrowserTab("iab", ${JSON.stringify(url)}, { visible: false });
await new Promise(r => setTimeout(r, 800));
await tab.setValue(3, "Glide software cursor & click");
await new Promise(r => setTimeout(r, 600));
await tab.click(5);
await new Promise(r => setTimeout(r, 600));
await tab.click(4);
await new Promise(r => setTimeout(r, 700));
await tab.setValue(3, "Compute compact AX diff");
await new Promise(r => setTimeout(r, 600));
await tab.click(4);
await tab.getAXState();
await new Promise(r => setTimeout(r, 1500));
await cua.hud.hide();
`;
    const res = await sendDaemonRpc(sockPath, "js", { code, timeoutMs: 60_000 }, 65_000);
    printReplResult(res);
  } finally {
    server.close();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  if (cmd === 'skill') {
    const result = await skillCli(argv.slice(1), {unregister:async name=>{if(fs.existsSync(getSocketPath()))await sendDaemonRpc(getSocketPath(),'skill_unregister',{name});},run: async (name,args,options) => {
      await ensureDaemonRunning();
      const response=await sendDaemonRpc(getSocketPath(), 'skill_run', {name,args,...options,callerPids:callerProcessChain()});
      if(!response.ok)throw new Error((response.error || 'Skill failed').split('\n')[0]);
      return response.result;
    }});
    console.log(typeof result === 'string' ? result : JSON.stringify(result,null,2));
    return;
  }

  if (cmd === "agents") {
    const { installAgentIntegrations, agentIntegrationStatus } = await import("../src/agent-integration.mjs");
    const rows = argv[1] === "install" ? installAgentIntegrations() : agentIntegrationStatus();
    for (const r of rows) console.log(`${r.item.padEnd(20)} ${r.status}${r.path ? `  ${r.path}` : ""}`);
    if (argv[1] !== "install") console.log("\nRun `1act agents install` to make 1Act discoverable by your AI tools.");
    return;
  }

  if (cmd === "mcp") {
    await runMcpServer();
    return;
  }

  if (cmd === "prompt") {
    printAgentPrompt();
    return;
  }

  if (cmd === "docs") {
    console.log(CORE_DOCUMENTATION);
    return;
  }

  const jsonFlag = argv.includes("--json");
  const timeoutIdx = argv.indexOf("--timeout");
  const timeoutMs = timeoutIdx !== -1 ? Number(argv[timeoutIdx + 1]) || 120_000 : 120_000;

  if (cmd === "stop") {
    const sockPath = getSocketPath();
    if (!fs.existsSync(sockPath)) {
      console.log("1Act daemon is not running.");
      return;
    }
    try {
      await sendDaemonRpc(sockPath, "stop", {}, 5000);
      console.log("1Act daemon stopped.");
    } catch {
      try {
        fs.unlinkSync(sockPath);
      } catch {
        // ignore
      }
      console.log("Cleaned up stale daemon socket.");
    }
    return;
  }

  const sockPath = await ensureDaemonRunning();

  if (cmd === "status") {
    const res = await sendDaemonRpc(sockPath, "status");
    if (jsonFlag) console.log(JSON.stringify(res, null, 2));
    else {
      const me = callerSession().session;
      console.log(res.busy ? `busy: ${res.active.label} for ${Math.round(res.active.sinceMs / 1000)}s` : "idle");
      for (const [i, w] of res.waiting.entries()) console.log(`  queued #${i + 1}: ${w.label} (${Math.round(w.sinceMs / 1000)}s)`);
      console.log(`sessions: ${res.sessions.join(", ") || "(none)"}  (this caller: ${me})`);
    }
    return;
  }

  if (cmd === "reset" || cmd === "js_reset") {
    const res = await sendDaemonRpc(sockPath, "js_reset");
    console.log(jsonFlag ? JSON.stringify(res, null, 2) : res.message);
    return;
  }

  if (cmd === "turn-ended" || cmd === "turn_ended") {
    const closeUnmarkedTabs = !argv.includes("--keep-unmarked");
    const status = argv.includes("--cancelled") ? "cancelled" : "completed";
    const res = await sendDaemonRpc(sockPath, "turn_ended", { status, closeUnmarkedTabs });
    console.log(jsonFlag ? JSON.stringify(res, null, 2) : `turn_ended (${status}) processed.`);
    return;
  }

  if (cmd === "ext-reload" || cmd === "ext_reload") {
    const res = await sendDaemonRpc(sockPath, "ext_reload");
    if (jsonFlag) {
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (res.ok) {
      console.log(`Triggered Chrome extension hot-reload via ${res.bridgeUrl}.`);
    } else {
      console.error(`Error: ${res.error || "Chrome extension is not connected."}`);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "demo") {
    await runVisualDemo(sockPath);
    return;
  }

  if (cmd === "setup") {
    const installedApp = ensureInstalledAppBundle();
    const verifyImmediately = argv.includes("--verify");
    const res = await sendDaemonRpc(sockPath, "setup", { verifyImmediately }, 20_000);
    if (jsonFlag) {
      console.log(JSON.stringify({ installedApp, ...res }, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (!res.ok) {
      console.error(`Error opening setup wizard: ${res.error || "Unknown error"}`);
      process.exitCode = 1;
      return;
    }
    console.log("Opened 1Act Permission & Connection Wizard.");
    console.log(`  App Bundle:         ${installedApp}`);
    console.log(`  Unix Socket:        ${res.mac?.socketPath || "(stdio)"}`);
    console.log(`  Extension Bridge:   ${res.bridgeUrl}`);
    console.log(`  Extension Dir:      ${res.extensionDir}`);
    return;
  }

  if (cmd === "doctor") {
    const res = await sendDaemonRpc(sockPath, "doctor");
    if (jsonFlag) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log("1act doctor");
    console.log(`  Daemon PID:         ${res.daemonPid}`);
    console.log(`  Socket:             ${res.socketPath}`);
    if (res.mac?.error) {
      console.log(`  macOS Engine:       ERROR (${res.mac.error})`);
    } else {
      console.log(`  macOS Bundle:       ${res.mac?.bundleId || "(unbundled)"} (${res.mac?.executable || ""})`);
      if (res.mac?.socketPath) {
        console.log(`  macOS Unix Socket:  ${res.mac.socketPath}`);
      }
      console.log(`  macOS Accessibility:${res.mac?.accessibility ? " GRANTED" : ` MISSING (run "1act setup" or enable ${resolveMacAppBundle()} in System Settings -> Accessibility)`}`);
      console.log(`  macOS Screen Rec:   ${res.mac?.screenRecording ? "GRANTED" : `MISSING (run "1act setup" or enable ${resolveMacAppBundle()} in System Settings -> Screen Recording)`}`);
    }
    console.log(`  IAB Chromium Binary:${res.browser?.executablePath ? ` ${res.browser.executablePath}` : " NOT FOUND"}`);
    console.log(
      `  Chrome Extension:   ${
        res.browser?.chromeExtensionConnected
          ? `CONNECTED (id=${res.browser.chromeExtensionInfo?.extensionId || "?"}, version=${res.browser.chromeExtensionInfo?.version || "?"}, bridge=${res.browser.chromeExtensionBridgeUrl})`
          : `${res.browser?.chromeExtensionReconnecting ? "RECONNECTING" : "NOT CONNECTED"} (bridge=${res.browser?.chromeExtensionBridgeUrl} — fail-closed for "chrome" until loaded in chrome://extensions)`
      }`
    );
    if (res.browser?.chromeExtensionConnected) {
      // Step 4 of setup: the per-extension "Allow User Scripts" toggle (page scripts / dynamic skills).
      let us = null;
      try {
        const httpUrl = String(res.browser.chromeExtensionBridgeUrl || "").replace(/^ws/, "http");
        const r = await fetch(httpUrl, { signal: AbortSignal.timeout(1500) });
        us = (await r.json()).userScripts;
      } catch {}
      const id = res.browser.chromeExtensionInfo?.extensionId || "<id>";
      console.log(`  Chrome User Scripts:${us == null ? " UNKNOWN" : us.available ? " ENABLED" : ` OFF (open chrome://extensions/?id=${id} and turn on "Allow User Scripts")`}`);
    }
    const prof = res.browser?.chromeExtensionProfileCheck;
    if (prof) {
      if (prof.installed) {
        const summary = prof.matches
          .map((m) => `${m.profile} [${m.enabled ? "enabled" : "disabled"}, id=${m.extensionId}]`)
          .join(", ");
        console.log(`  Chrome Profile Ext: INSTALLED (${summary})`);
      } else {
        console.log(
          `  Chrome Profile Ext: NOT INSTALLED (load unpacked ${prof.extensionPath} in chrome://extensions -> Developer mode; supports auto hot-reload)`
        );
      }
    }
    return;
  }

  const shortcuts = {
    state: "await cua.getState();",
    apps: "await cua.listApps();",
    browsers: "await cua.listBrowsers();",
    tabs: "await cua.listTabs();",
  };

  if (shortcuts[cmd]) {
    const res = await sendDaemonRpc(sockPath, "js", { code: shortcuts[cmd], timeoutMs, callerPids: callerProcessChain() });
    printReplResult(res, { json: jsonFlag });
    return;
  }

  if (cmd === "js") {
    let code = "";
    const fileIdx = argv.indexOf("--file");
    if (fileIdx !== -1 && argv[fileIdx + 1]) {
      code = fs.readFileSync(argv[fileIdx + 1], "utf8");
    } else {
      // Collect positional args after `js` excluding known flags
      const rest = [];
      for (let i = 1; i < argv.length; i++) {
        if (argv[i] === "--json") continue;
        if (argv[i] === "--timeout") {
          i++;
          continue;
        }
        rest.push(argv[i]);
      }
      if (rest.length === 0 || rest[0] === "-") {
        code = await readStdinAll();
      } else {
        code = rest.join(" ");
      }
    }

    if (!code.trim()) {
      console.error("Usage: 1act js '<code>' or pipe code via stdin (`1act js -`)");
      process.exit(1);
    }

    const res = await sendDaemonRpc(sockPath, "js", { code, timeoutMs, callerPids: callerProcessChain() }, timeoutMs + 10_000);
    printReplResult(res, { json: jsonFlag });
    return;
  }

  console.error(`Unknown command: ${cmd}\nRun "1act --help" for usage.`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
