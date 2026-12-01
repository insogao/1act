import { browserSession } from './chrome-extension-bridge.mjs';
import { skillNativeOptions } from './skill-native.mjs';
import { UserSkills } from './user-skills.mjs';
import { connectSkillBridge } from './skill-bridge.mjs';
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BrowserRuntime } from "./browser-runtime.mjs";
import { MacComputerUseClient } from "./mac-client.mjs";
import { BusyError, BusyLock } from "./busy-lock.mjs";
import { CuaReplEngine } from "./repl-engine.mjs";
import { execFileSync } from "node:child_process";
import { callerProcessChain } from "./presentation-host.mjs";

// Same rule as the CLI's callerSession(): nearest ancestor that is not a shell or Node wrapper.
// Used when the CLI could not run ps itself (sandboxed agent shells).
const SESSION_SKIP = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "login", "env", "node", "timeout", "sudo", "script", "xargs", "npx", "npm", "1act", "sandbox-cli", "sandbox-exec"]);
const sessionByPid = new Map();
function resolveSessionFromPid(startPid) {
  if (sessionByPid.has(startPid)) return sessionByPid.get(startPid);
  let found = null;
  try {
    for (const pid of callerProcessChain(startPid)) {
      const name = path.basename(execFileSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 1000 }).trim()).replace(/^-/, "");
      if (name && !SESSION_SKIP.has(name)) { found = `${name}:${pid}`; break; }
    }
  } catch {}
  if (sessionByPid.size > 500) sessionByPid.clear();
  sessionByPid.set(startPid, found);
  return found;
}

export function getRuntimeDir() {
  return process.env.ONEACT_RUNTIME_DIR || path.join(os.homedir(), ".1act", "runtime");
}

export function getSocketPath(runtimeDir = getRuntimeDir()) {
  return path.join(runtimeDir, "repl.sock");
}

export async function startDaemon({ runtimeDir = getRuntimeDir() } = {}) {
  fs.mkdirSync(runtimeDir, { recursive: true });
  const sockPath = getSocketPath(runtimeDir);
  const pidPath = path.join(runtimeDir, "daemon.pid");

  if (fs.existsSync(sockPath)) {
    try {
      fs.unlinkSync(sockPath);
    } catch {
      // ignore
    }
  }

  const macClient = new MacComputerUseClient({ runtimeDir });
  const browserRuntime = new BrowserRuntime({ hudClient: macClient });
  const userSkills = new UserSkills({runtimeDir,...skillNativeOptions(macClient,browserRuntime,runtimeDir), call: async (method,args) => {
    await browserRuntime.assertChromeExtensionConnected();
    return browserRuntime.extensionBridge.call(method,args,{timeoutMs:180_000});
  }});
  const skillBridge=connectSkillBridge(browserRuntime.extensionBridge,userSkills);
  // One JS binding scope per calling agent so two agents never overwrite each other's `tab`
  // variables. The CLI derives the session from the calling agent process (or ONEACT_SESSION).
  const sessionIdleMs = Number(process.env.ONEACT_SESSION_IDLE_MS || 2 * 60 * 60 * 1000);
  const sessions = new Map();
  const replFor = (key = "default") => {
    const now = Date.now();
    for (const [k, s] of sessions) if (k !== key && now - s.lastUsed > sessionIdleMs) sessions.delete(k);
    let s = sessions.get(key);
    if (!s) {
      s = {
        repl: new CuaReplEngine({ macClient, browserRuntime, runtimeDir, surfaces: { computer: true, browser: true } }),
        lastUsed: now,
      };
      sessions.set(key, s);
    }
    s.lastUsed = now;
    return s.repl;
  };
  const lock = new BusyLock();
  const turnIdleMs = Math.max(1, Number(process.env.ONEACT_TURN_IDLE_MINUTES || 10)) * 60000;
  const turnCalls = new Map();
  const turnSweep = setInterval(async()=>{
    if(lock.status().busy)return;
    for(const [session,last] of turnCalls)if(Date.now()-last>=turnIdleMs){
      const release=await lock.acquire({session,label:'idle turn cleanup'});
      try{await browserSession.run(session,()=>browserRuntime.handleTurnEnded());turnCalls.delete(session);}catch{}finally{release();}
    }
  },30000);turnSweep.unref();
  const defaultQueueTimeoutMs = Number(process.env.ONEACT_QUEUE_TIMEOUT_MS || 180_000);

  const idleTimeoutMs = Number(process.env.ONEACT_IDLE_TIMEOUT_MS || 30 * 60 * 1000);
  let idleTimer = null;
  let shuttingDown = false;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        shutdown(0);
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  let server;
  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) clearTimeout(idleTimer);
    clearInterval(turnSweep);
    try {
      server?.close();
    } catch {
      // ignore
    }
    await browserRuntime.closeAll().catch(() => {});
    macClient.close();
    for (const p of [sockPath, pidPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
    process.exit(exitCode);
  };

  server = net.createServer((socket) => {
    let buffer = "";
    let markGone;
    const gone = new Promise((resolve) => (markGone = resolve));
    socket.on("close", () => markGone());
    socket.on("error", () => markGone());
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;

        let req;
        try {
          req = JSON.parse(line);
        } catch (err) {
          socket.write(JSON.stringify({ id: null, ok: false, error: `Invalid JSON: ${err.message}` }) + "\n");
          continue;
        }

        resetIdleTimer();
        let session = String(req.params?.session || "default");
        if (session === "default" && Number.isInteger(req.params?.sessionPid)) session = resolveSessionFromPid(req.params.sessionPid) || session;
        if (process.env.ONEACT_DEBUG_HOST) fs.appendFileSync(process.env.ONEACT_DEBUG_HOST, JSON.stringify({ t: Date.now(), method: req.method, session, sessionPid: req.params?.sessionPid, callerPids: req.params?.callerPids }) + "\n");
        const label = String(req.params?.label || session);
        turnCalls.set(session,Date.now());
        if (req.method === "status") {
          socket.write(JSON.stringify({ id: req.id, ok: true, ...lock.status(), sessions: [...sessions.keys()] }) + "\n");
          continue;
        }
        (async () => {
          let release = null;
          try {
            if (req.method !== "ping" && req.method !== "stop") {
              release = await lock.acquire(
                { session, label },
                {
                  queueTimeoutMs: Number(req.params?.queueTimeoutMs ?? defaultQueueTimeoutMs),
                  gone,
                  onQueued: (info) => socket.write(JSON.stringify({ id: req.id, event: "queued", ...info }) + "\n"),
                }
              );
              if (release.waitedMs > 0 && req.method === "js") {
                socket.write(JSON.stringify({ id: req.id, event: "started", waitedMs: release.waitedMs }) + "\n");
              }
            }
            // Best-effort activity heartbeat for idle turn-end cleanup. Never block a request on it:
            // an older extension (before reload) does not know this RPC, and ext_reload must still work.
            if (browserRuntime.extensionBridge.isConnected) {
              browserRuntime.extensionBridge.call("touchSession", { sessionId: session }).catch(() => {});
            }
            let result;
            switch (req.method) {
              case "ping":
                result = { ok: true, pid: process.pid, runtimeDir };
                break;
              case "skill_unregister":
                userSkills.queueUnregister(req.params.name);await skillBridge.flush();result={ok:true,queued:!browserRuntime.extensionBridge.isConnected};break;
              case "skill_run": {
                const controller=new AbortController();gone.then(()=>controller.abort());
                result = {ok:true,result:await userSkills.run(req.params.name, req.params.args || {},{session,signal:controller.signal,version:req.params.version,callerPids:req.params.callerPids})};
                break;
              }
              case "js":
                await macClient.clearCancelled();
                if (Array.isArray(req.params?.callerPids)) await macClient.autoAttachHost(req.params.callerPids);
                result = await browserSession.run(session, () => replFor(session).evalJs(String(req.params?.code ?? ""), {
                  timeoutMs: req.params?.timeoutMs ?? 120_000,
                }));
                break;
              case "js_reset":
                result = replFor(session).reset();
                break;
              case "turn_ended":
                await browserSession.run(session, () => browserRuntime.handleTurnEnded({ closeUnmarked: req.params?.closeUnmarkedTabs ?? true, status: req.params?.status || "completed" }));
                await browserSession.run(session, () => macClient.turnEnded({ status: req.params?.status || "completed" }));
                result = { ok: true };
                break;
              case "ext_reload": {
                const reloadRes = browserRuntime.extensionBridge.triggerReload({ manual: true });
                result = {
                  ok: reloadRes.sent,
                  ...reloadRes,
                  bridgeUrl: browserRuntime.extensionBridge.bridgeUrl,
                  ...(reloadRes.sent
                    ? {}
                    : {
                        error: `Chrome extension is not connected on ${browserRuntime.extensionBridge.bridgeUrl}.`,
                      }),
                };
                break;
              }
              case "setup": {
                browserRuntime.extensionBridge.start();
                const macSetup = await macClient.showSetup({
                  bridgeUrl: browserRuntime.extensionBridge.bridgeUrl,
                  extensionDir: browserRuntime.extensionBridge.extensionDir,
                  verifyImmediately: Boolean(req.params?.verifyImmediately),
                });
                result = {
                  ok: true,
                  bridgeUrl: browserRuntime.extensionBridge.bridgeUrl,
                  extensionDir: browserRuntime.extensionBridge.extensionDir,
                  mac: macSetup,
                };
                break;
              }
              case "doctor": {
                let macPerms = null;
                let macError = null;
                try {
                  macPerms = await macClient.checkPermissions();
                } catch (err) {
                  macError = err.message;
                }
                const browserAvail = await browserRuntime.checkAvailability({probeMs: 4000});
                result = {
                  ok: true,
                  daemonPid: process.pid,
                  socketPath: sockPath,
                  mac: macPerms || { error: macError },
                  browser: browserAvail,
                };
                break;
              }
              case "stop":
                socket.write(JSON.stringify({ id: req.id, ok: true, result: { stopped: true } }) + "\n");
                socket.end();
                setTimeout(() => shutdown(0), 50);
                return;
              default:
                result = { ok: false, error: `Unknown daemon method: ${req.method}` };
            }
            socket.write(JSON.stringify({ id: req.id, ...result }) + "\n");
          } catch (err) {
            socket.write(
              JSON.stringify({
                id: req.id,
                ok: false,
                error: err instanceof BusyError ? err.message : err instanceof Error ? err.stack || err.message : String(err),
                ...(err instanceof BusyError ? { busy: err.busy } : {}),
              }) + "\n"
            );
          } finally {
            release?.();
          }
        })();
      }
    });
  });

  server.listen(sockPath, () => {
    fs.chmodSync(sockPath, 0o600);
    fs.writeFileSync(pidPath, String(process.pid), "utf8");
    resetIdleTimer();
  });

  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
}

// Allow running directly as background process: `node src/daemon.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
  startDaemon().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
