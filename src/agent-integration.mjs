// Makes 1Act discoverable by the user's own AI agents without pasting prompts:
// 1. `1act` on PATH (~/.local/bin/1act -> ~/.1act/bin/1act).
// 2. One short bootstrap skill (agent-skill/SKILL.md) copied to ~/.1act/agent-skill/1act and
//    symlinked into each installed agent's skill folder (shared ~/.agents, Claude Code, Codex,
//    WorkBuddy, CodeBuddy). Same pattern other agent tools use; existing foreign entries named
//    `1act` are never overwritten.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function agentSkillTargets(home = os.homedir()) {
  return [
    { agent: "shared (~/.agents)", dir: path.join(home, ".agents", "skills") },
    { agent: "Claude Code", dir: path.join(home, ".claude", "skills") },
    { agent: "Codex", dir: path.join(home, ".codex", "skills") },
    { agent: "WorkBuddy", dir: path.join(home, ".workbuddy", "skills") },
    { agent: "CodeBuddy", dir: path.join(home, ".codebuddy", "skills") },
  ];
}

function linkPointsTo(linkPath, target) {
  try {
    return fs.lstatSync(linkPath).isSymbolicLink() && path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath)) === target;
  } catch {
    return false;
  }
}

export function installAgentIntegrations({ home = os.homedir(), oneActRoot = path.join(home, ".1act") } = {}) {
  const report = [];
  const cli = path.join(oneActRoot, "bin", "1act");

  // 1. PATH entry
  const binDir = path.join(home, ".local", "bin");
  const binLink = path.join(binDir, "1act");
  if (fs.existsSync(cli)) {
    fs.mkdirSync(binDir, { recursive: true });
    if (linkPointsTo(binLink, cli)) report.push({ item: "PATH", status: "ok", path: binLink });
    else if (fs.existsSync(binLink) || fs.lstatSync(binLink, { throwIfNoEntry: false })) report.push({ item: "PATH", status: "skipped (existing file not owned by 1Act)", path: binLink });
    else {
      fs.symlinkSync(cli, binLink);
      report.push({ item: "PATH", status: "installed", path: binLink });
    }
    const onPath = (process.env.PATH || "").split(":").includes(binDir);
    if (!onPath) report.push({ item: "PATH", status: `note: ${binDir} is not in this shell's PATH; agents can still use ${cli}` });
  }

  // 2. Bootstrap skill
  const skillDir = path.join(oneActRoot, "agent-skill", "1act");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "agent-skill", "SKILL.md"), path.join(skillDir, "SKILL.md"));
  for (const { agent, dir } of agentSkillTargets(home)) {
    if (!fs.existsSync(path.dirname(dir))) continue; // agent not installed
    const link = path.join(dir, "1act");
    if (linkPointsTo(link, skillDir)) { report.push({ item: agent, status: "ok", path: link }); continue; }
    if (fs.lstatSync(link, { throwIfNoEntry: false })) { report.push({ item: agent, status: "skipped (existing 1act entry not owned by 1Act)", path: link }); continue; }
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(skillDir, link);
    report.push({ item: agent, status: "installed", path: link });
  }
  return report;
}

export function agentIntegrationStatus({ home = os.homedir(), oneActRoot = path.join(home, ".1act") } = {}) {
  const skillDir = path.join(oneActRoot, "agent-skill", "1act");
  const status = [{ item: "PATH", status: linkPointsTo(path.join(home, ".local", "bin", "1act"), path.join(oneActRoot, "bin", "1act")) ? "ok" : "missing" }];
  for (const { agent, dir } of agentSkillTargets(home)) {
    if (!fs.existsSync(path.dirname(dir))) continue;
    status.push({ item: agent, status: linkPointsTo(path.join(dir, "1act"), skillDir) ? "ok" : "missing" });
  }
  return status;
}
