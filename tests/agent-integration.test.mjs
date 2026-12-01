import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installAgentIntegrations, agentIntegrationStatus } from "../src/agent-integration.mjs";

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "1act-agents-"));
  const root = path.join(home, ".1act");
  const bundled = path.join(root, "1Act.app", "Contents", "Resources", "agent-skill", "1act");
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(path.join(bundled, "SKILL.md"), "---\nname: 1act\n---\n");
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, "bin", "1act"), "#!/bin/sh\n", { mode: 0o755 });
  return { home, root, bundled };
}

test("links installed agents to the app-bundled skill, like ego lite", () => {
  const { home, root, bundled } = fakeHome();
  fs.mkdirSync(path.join(home, ".claude"));
  fs.mkdirSync(path.join(home, ".codex"));
  // An older install copied the skill as a real folder: it must become the link.
  fs.mkdirSync(path.join(root, "agent-skill", "1act"), { recursive: true });
  fs.writeFileSync(path.join(root, "agent-skill", "1act", "SKILL.md"), "---\nname: 1act\n---\nold\n");

  installAgentIntegrations({ home, oneActRoot: root });
  const stable = path.join(root, "agent-skill", "1act");
  assert.equal(fs.realpathSync(stable), fs.realpathSync(bundled));
  assert.equal(fs.readlinkSync(path.join(home, ".claude", "skills", "1act")), stable);
  assert.equal(fs.readlinkSync(path.join(home, ".codex", "skills", "1act")), stable);
  assert.equal(fs.existsSync(path.join(home, ".cursor")), false, "agents that are not installed get nothing");
  assert.equal(fs.readlinkSync(path.join(home, ".local", "bin", "1act")), path.join(root, "bin", "1act"));
  assert.ok(agentIntegrationStatus({ home, oneActRoot: root }).every((s) => s.status === "ok"));
});

test("Codex allow rules are added once and existing rules are kept", () => {
  const { home, root } = fakeHome();
  fs.mkdirSync(path.join(home, ".codex", "rules"), { recursive: true });
  const rules = path.join(home, ".codex", "rules", "default.rules");
  fs.writeFileSync(rules, 'prefix_rule(pattern=["git", "add"], decision="allow")');
  installAgentIntegrations({ home, oneActRoot: root });
  installAgentIntegrations({ home, oneActRoot: root });
  const text = fs.readFileSync(rules, "utf8");
  assert.ok(text.startsWith('prefix_rule(pattern=["git", "add"], decision="allow")\n'));
  assert.equal(text.match(/pattern=\["1act"\]/g)?.length, 1);
  assert.equal(text.split(path.join(root, "bin", "1act")).length - 1, 1);
});

test("never replaces a foreign 1act entry", () => {
  const { home, root } = fakeHome();
  const foreign = path.join(home, ".claude", "skills", "1act");
  fs.mkdirSync(foreign, { recursive: true });
  fs.writeFileSync(path.join(foreign, "SKILL.md"), "---\nname: something-else\n---\n");
  const report = installAgentIntegrations({ home, oneActRoot: root });
  assert.match(report.find((r) => r.item === "Claude Code").status, /skipped/);
  assert.equal(fs.lstatSync(foreign).isDirectory(), true);
});
