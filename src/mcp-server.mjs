import { skillNativeOptions } from './skill-native.mjs';
import { UserSkills } from './user-skills.mjs';
import { connectSkillBridge } from './skill-bridge.mjs';
import fs from "node:fs";
import { createSkillRegistry, SKILL_META_TOOLS } from "./skill-registry.mjs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { BrowserRuntime } from "./browser-runtime.mjs";
import { TOOL_JS_DESCRIPTION, TOOL_RESET_DESCRIPTION } from "./instructions.mjs";
import { MacComputerUseClient } from "./mac-client.mjs";
import { CuaReplEngine } from "./repl-engine.mjs";

/**
 * Zero-dependency MCP Stdio Server exposing 1Act `cua_repl` tools:
 * - `js`: execute JavaScript in the persistent `cua` REPL
 * - `js_reset`: reset JS bindings without closing tabs/apps
 * - `turn_ended`: clean up temporary tabs and complete PiP state
 */
export async function runMcpServer() {
  const runtimeDir =
    process.env.ONEACT_RUNTIME_DIR ||
    path.join(os.homedir(), ".1act", `mcp-${process.pid}`);
  fs.mkdirSync(runtimeDir, { recursive: true });

  const macRuntimeDir =
    process.env.ONEACT_RUNTIME_DIR || path.join(os.homedir(), ".1act", "runtime");
  const macClient = new MacComputerUseClient({ runtimeDir: macRuntimeDir, ...skillNativeOptions(macClient,browserRuntime,macRuntimeDir) });
  const browserRuntime = new BrowserRuntime({ hudClient: macClient });
  const repl = new CuaReplEngine({
    macClient,
    browserRuntime,
    runtimeDir,
    surfaces: { computer: true, browser: true },
  });

  const skills = createSkillRegistry(async (method, args) => {
    await browserRuntime.assertChromeExtensionConnected();
    return browserRuntime.extensionBridge.call(method, args, { timeoutMs: method === 'mediaDownload' || method === 'skillSave' ? 180_000 : 45_000 });
  }, { runtimeDir: macRuntimeDir, ...skillNativeOptions(macClient,browserRuntime,macRuntimeDir) });

  connectSkillBridge(browserRuntime.extensionBridge, new UserSkills({runtimeDir:macRuntimeDir,...skillNativeOptions(macClient,browserRuntime,macRuntimeDir), call: async (method,args) => {await browserRuntime.assertChromeExtensionConnected();return browserRuntime.extensionBridge.call(method,args,{timeoutMs:180_000});}}));

  const send = (msg) => {
    process.stdout.write(JSON.stringify(msg) + "\n");
  };

  const cleanup = async () => {
    await browserRuntime.closeAll().catch(() => {});
    macClient.close();
  };

  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => {},
      () => {}
    );
    return next;
  };

  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    enqueue(async () => {
      // Notifications have no `id`
      if (req.id === undefined || req.id === null) {
        return;
      }

      try {
        switch (req.method) {
          case "initialize": {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                protocolVersion: req.params?.protocolVersion || "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: {
                  name: "1act-cua-repl",
                  version: "1.0.0",
                },
                instructions:
                  "UI automation through cua_repl using the initialized `cua` API for macOS native apps and browsers.",
              },
            });
            break;
          }

          case "ping": {
            send({ jsonrpc: "2.0", id: req.id, result: {} });
            break;
          }

          case "tools/list": {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                tools: [
                  ...SKILL_META_TOOLS,
                  {
                    name: "js",
                    description: TOOL_JS_DESCRIPTION,
                    inputSchema: {
                      type: "object",
                      properties: {
                        code: {
                          type: "string",
                          description:
                            "JavaScript to execute using the initialized cua_repl runtime.",
                        },
                        title: {
                          type: "string",
                          description:
                            "Short user-facing description of what this code block is doing.",
                        },
                        timeout_ms: {
                          type: "number",
                          description: "Optional execution timeout in milliseconds (default 120000).",
                        },
                      },
                      required: ["code"],
                    },
                  },
                  {
                    name: "js_reset",
                    description: TOOL_RESET_DESCRIPTION,
                    inputSchema: {
                      type: "object",
                      properties: {},
                    },
                  },
                  {
                    name: "turn_ended",
                    description: "Notify cua_repl that the assistant turn has ended (cleans up unmarked temporary tabs and triggers PiP completion).",
                    inputSchema: {
                      type: "object",
                      properties: {
                        status: { type: "string", enum: ["completed", "cancelled", "failed"] },
                        close_unmarked_tabs: { type: "boolean" },
                      },
                    },
                  },
                ],
              },
            });
            break;
          }

          case "tools/call": {
            const toolName = req.params?.name;
            const args = req.params?.arguments || {};

            if (['skills_list', 'skills_describe', 'skills_run'].includes(toolName)) {
              try {
                const value = toolName === 'skills_list' ? skills.list() : toolName === 'skills_describe' ? skills.describe(args.name) : await skills.run(args.name, args.args || {});
                send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false } });
              } catch (error) {
                send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: error.message }], isError: true } });
              }
              break;
            }

            if (toolName === "turn_ended") {
              await browserRuntime.handleTurnEnded({ closeUnmarked: Boolean(args.close_unmarked_tabs), status: args.status || "completed" });
              await macClient.turnEnded({ status: args.status || "completed" });
              send({
                jsonrpc: "2.0",
                id: req.id,
                result: { content: [{ type: "text", text: "turn_ended processed." }], isError: false },
              });
              break;
            }

            if (toolName === "js_reset") {
              const res = repl.reset();
              send({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  content: [{ type: "text", text: res.message }],
                  isError: false,
                },
              });
              break;
            }

            if (toolName === "js") {
              await macClient.clearCancelled();
              await macClient.autoAttachHost();
              const res = await repl.evalJs(String(args.code ?? ""), {
                timeoutMs: Number(args.timeout_ms || 120_000),
              });
              const content = [];
              for (const item of res.outputs || []) {
                if (item.type === "text") {
                  content.push({ type: "text", text: item.text });
                } else if (item.type === "image") {
                  content.push({
                    type: "image",
                    data: item.base64,
                    mimeType: item.mimeType || "image/png",
                  });
                }
              }
              if (res.returnValue !== undefined && content.length === 0) {
                content.push({ type: "text", text: res.returnValue });
              }
              if (!res.ok) {
                content.push({ type: "text", text: `Error: ${res.error}` });
              }
              if (content.length === 0) {
                content.push({ type: "text", text: "(ok)" });
              }

              send({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  content,
                  isError: !res.ok,
                },
              });
              break;
            }

            send({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32601, message: `Unknown tool: ${toolName}` },
            });
            break;
          }

          default: {
            send({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32601, message: `Method not found: ${req.method}` },
            });
          }
        }
      } catch (err) {
        send({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    });
  });

  rl.on("close", async () => {
    await cleanup();
    process.exit(0);
  });

  process.on("SIGINT", async () => {
    await cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });
}
