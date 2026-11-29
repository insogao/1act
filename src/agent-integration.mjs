// Makes 1Act discoverable by the user's own AI agents without pasting prompts. Same layout as
// ego lite (its browser runs this on every launch; 1Act.app does too, see AgentIntegration.swift):
//   ~/.1act/agent-skill/1act  -> <installed 1Act.app>/Contents/Resources/agent-skill/1act
//   <agent home>/skills/1act  -> ~/.1act/agent-skill/1act   (only agents that are installed)
//   ~/.local/bin/1act         -> ~/.1act/bin/1act
//   ~/.codex/rules/default.rules: allow rules for the 1act CLI
// Entries named `1act` that 1Act did not create are never touched.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function agentSkillTargets(home = os.homedir()) {
  return [
    { agent: "shared (~/.agents)", home: ".agents" },
    { agent: "Claude Code", home: ".claude" },
    { agent: "Codex", home: ".codex" },
    { agent: "WorkBuddy", home: ".workbuddy" },
    { agent: "Cursor", home: ".cursor" },
    { agent: "GitHub Copilot (VS Code)", home: ".copilot" },
    { agent: "Gemini / Antigravity", home: path.join(".gemini", "config") },
    { agent: "ZCode", home: ".zcode" },
    { agent: "Reasonix", home: ".reasonix" },
  ].map((t) => ({ ...t, home: path.join(home, t.home), dir: path.join(home, t.home, "skills") }));
}

const isOneActSkill = (dir) => { try { return fs.readFileSync(path.join(dir, "SKILL.md"), "utf8").includes("\nname: 1act\n"); } catch { return false; } };

function readLink(p) {
  try { return fs.lstatSync(p).isSymbolicLink() ? path.resolve(path.dirname(p), fs.readlinkSync(p)) : null; } catch { return null; }
}
const linkPointsTo = (p, target) => readLink(p) === target;

/** Create or repair `p -> target`; replace only entries owned by 1Act. Returns a status string. */
function ensureLink(p, target, oneActRoot) {
  const current = readLink(p);
  if (current === target) return "ok";
  if (current != null) {
    if (!current.startsWith(oneActRoot + path.sep) && fs.existsSync(current) && !isOneActSkill(current)) return "skipped (existing link not owned by 1Act)";
    fs.rmSync(p, { force: true });
  } else if (fs.existsSync(p)) {
    if (!isOneActSkill(p)) return "skipped (existing entry not owned by 1Act)";
    fs.rmSync(p, { recursive: true, force: true }); // older copied 1act skill folder
  }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.symlinkSync(target, p);
  return "installed";
}

/** Codex asks before each shell command unless a prefix rule allows it (ego lite does the same). */
function allowInCodex(home, cli) {
  if (!fs.existsSync(path.join(home, ".codex"))) return null;
  const file = path.join(home, ".codex", "rules", "default.rules");
  let current = "";
  try { current = fs.readFileSync(file, "utf8"); } catch {}
  const missing = ["1act", cli].map((c) => `prefix_rule(pattern=["${c}"], decision="allow")`).filter((r) => !current.includes(r));
  if (!missing.length) return "ok";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, current + (current && !current.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n");
  return "installed";
}

export function installAgentIntegrations({ home = os.homedir(), oneActRoot = path.join(home, ".1act") } = {}) {
  const report = [];
  const cli = path.join(oneActRoot, "bin", "1act");

  // 1. Stable skill entry -> skill bundled in the installed app (falls back to the source tree).
  const bundled = path.join(oneActRoot, "1Act.app", "Contents", "Resources", "agent-skill", "1act");
  const source = fs.existsSync(path.join(bundled, "SKILL.md")) ? bundled : path.join(ROOT, "agent-skill", "1act");
  const stable = path.join(oneActRoot, "agent-skill", "1act");
  report.push({ item: "skill", status: ensureLink(stable, source, oneActRoot), path: stable });

  // 2. Each installed agent's skill folder.
  for (const { agent, home: agentHome, dir } of agentSkillTargets(home)) {
    if (!fs.existsSync(agentHome)) continue; // agent not installed
    const link = path.join(dir, "1act");
    report.push({ item: agent, status: ensureLink(link, stable, oneActRoot), path: link });
  }

  // 3. PATH entry + Codex allow rule.
  if (fs.existsSync(cli)) {
    const binLink = path.join(home, ".local", "bin", "1act");
    report.push({ item: "PATH", status: ensureLink(binLink, cli, oneActRoot), path: binLink });
    if (!(process.env.PATH || "").split(":").includes(path.dirname(binLink))) {
      report.push({ item: "PATH", status: `note: ${path.dirname(binLink)} is not in this shell's PATH; agents can still use ${cli}` });
    }
    const codex = allowInCodex(home, cli);
    if (codex) report.push({ item: "Codex allow rule", status: codex, path: path.join(home, ".codex", "rules", "default.rules") });
  }
  return report;
}

export function agentIntegrationStatus({ home = os.homedir(), oneActRoot = path.join(home, ".1act") } = {}) {
  const stable = path.join(oneActRoot, "agent-skill", "1act");
  const status = [
    { item: "skill", status: fs.existsSync(path.join(stable, "SKILL.md")) ? "ok" : "missing" },
    { item: "PATH", status: linkPointsTo(path.join(home, ".local", "bin", "1act"), path.join(oneActRoot, "bin", "1act")) ? "ok" : "missing" },
  ];
  for (const { agent, home: agentHome, dir } of agentSkillTargets(home)) {
    if (!fs.existsSync(agentHome)) continue;
    status.push({ item: agent, status: linkPointsTo(path.join(dir, "1act"), stable) ? "ok" : "missing" });
  }
  return status;
}
