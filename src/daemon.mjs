import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BrowserRuntime } from "./browser-runtime.mjs";
import { MacComputerUseClient } from "./mac-client.mjs";
import { CuaReplEngine } from "./repl-engine.mjs";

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
  const repl = new CuaReplEngine({
    macClient,
    browserRuntime,
    runtimeDir,
    surfaces: { computer: true, browser: true },
  });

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

  // Serialize REPL calls so concurrent CLI invocations don't interleave outputs
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => {},
      () => {}
    );
    return next;
  };

  server = net.createServer((socket) => {
    let buffer = "";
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
        enqueue(async () => {
          try {
            let result;
            switch (req.method) {
              case "ping":
                result = { ok: true, pid: process.pid, runtimeDir };
                break;
              case "js":
                await macClient.clearCancelled();
                if (Array.isArray(req.params?.callerPids)) await macClient.autoAttachHost(req.params.callerPids);
                result = await repl.evalJs(String(req.params?.code ?? ""), {
                  timeoutMs: req.params?.timeoutMs ?? 120_000,
                });
                break;
              case "js_reset":
                result = repl.reset();
                break;
              case "turn_ended":
                await browserRuntime.handleTurnEnded({ closeUnmarked: Boolean(req.params?.closeUnmarkedTabs), status: req.params?.status || "completed" });
                await macClient.turnEnded({ status: req.params?.status || "completed" });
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
                const browserAvail = await browserRuntime.checkAvailability();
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
                error: err instanceof Error ? err.stack || err.message : String(err),
              }) + "\n"
            );
          }
        });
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
