# 1Act dynamic skills — design v3 (2026-11-29, supersedes v2 below)

**User decision:** 1Act is a tool for the user's own local AI. Skills run with the user's full
permissions by default — no sandbox, no modes, no workspace authorisation, no capability
grants, no approval prompts for local skills. A sandbox that cannot see Downloads or delete a
wrong file breaks the autonomous loop. The user's coding tool is the permission boundary.

Keep from v2: registry/discovery/MCP entry, site adapters, dev vs published skills (live source
vs immutable versions), versions/rollback/pause/uninstall, execution logs, full capability
surface (browser, userScripts, computer use, fs, shell, media, net, storage, ui, schedule/events).

Remaining light-weight safeguards (they never block normal AI work):
- Third-party skills (imported from URL/zip/git): record source and sha256 so list/logs can show
  origin and "modified since install". No prompt, no refusal — the AI decides, guarded by its own
  host tool (Codex/Claude safety rails). 1Act adds zero human-in-the-loop steps.
- Page scripts run in Chrome's USER_SCRIPT world so web pages themselves cannot call 1Act skills.
- Logs of every run for debugging and undo.
- Product rules unrelated to security stay: background input never raises the target (AGENTS.md),
  creator download settings stay respected in built-in media adapters.

---

# 1Act dynamic skills — design v2 (2026-11-29)

Product principle: security limits dangerous behaviour, not normal AI development. The
create → install → run → test → fix → rerun loop must work without extension rebuilds,
1Act restarts or repeated human approval, inside a workspace the user authorised once.

Keep: skill registry (`src/skill-registry.mjs`), dynamic discovery, MCP `skills_list/describe/run`,
site-adapter abstraction (`extension/media/`), daemon runtime, the capability broker pattern
(skill code asks the daemon over RPC; the daemon checks every call). Replace: per-file-hash
approval for every skill, Node `vm`/worker as the "security boundary", no-fs/no-shell rule,
single-module skills, deferring user scripts.

## 1. Threat model (what 1Act defends, honestly)

1Act is a privilege amplifier: its daemon and 1Act.app hold TCC grants (Accessibility, Screen
Recording), the user's logged-in Chrome, Downloads, and run outside the calling agent's own
sandbox. So 1Act must not become an escape hatch from the coding tool's permission mode.

Defended against:
- **Third-party skill code** (imported from a URL/zip/git) — untrusted.
- **Web content** — pages that user scripts touch, prompt-injected text steering an agent.
- **Accidental overreach** by an AI-authored skill (writes outside its workspace, wrong host,
  unrelated app).
- **Sandbox escape**: an agent running in a restricted host mode (e.g. Codex workspace-write)
  using 1Act skills to write/run/network beyond what its host allows.
- **Self-escalation**: an agent editing its own grant, policy or mode.

Not defended (state in docs): an agent that already has unrestricted shell as the user (it can
edit any file, kill the daemon). There, the host tool's mode is the boundary; 1Act only keeps
honest logs. Node `vm`/worker_threads are NOT a security boundary and are not described as one.

## 2. Modes (one global setting, user-owned)

Like Codex approval modes; minimal, not per-skill bureaucracy.

| Mode | Local dev skills (in authorised workspace) | Installed local skills | Third-party skills | Escalation beyond grant |
|---|---|---|---|---|
| Strict | each new version needs approval | approval per version | install review + integrity check + approval | always asks |
| Auto (default) | run freely within the workspace grant, no prompts on code change | run within their recorded grant | install review + integrity check; restricted default grant | asks |
| Developer | as Auto, plus shell/process in workspace and broader default grant chosen by user | as Auto | as Auto (never trusted by default) | asks |

- The policy file lives under `~/.1act/config/` (outside any skill workspace, never in a
  skill-writable path). Only the user changes it: via the 1Act app settings UI, or
  `1act policy …` when stdin is an interactive TTY. Agents cannot change mode or grants;
  a skill or agent request to escalate produces a pending request the user answers in the app.
- Approval binds to a **capability grant (scope)**, not to file bytes. Code changes inside
  the grant never prompt (except Strict). Requesting a capability outside the grant prompts.

## 3. Skill kinds and trust

- **Dev skill**: source lives in an authorised workspace (default `~/1act-dev/<name>/`, user
  may authorise others). Runs live from source, hot reloads, may contain multiple modules and
  npm-free local imports, tests and data. Grant = the workspace grant.
- **Installed skill**: `1act skill publish <name>` (or install) copies an immutable version to
  `~/.1act/skills/<name>/versions/<version>/` with a lock file (sha256 of every file).
  Versions list, activate, rollback, pause (disable), uninstall (data kept unless `--purge`).
- **Local vs third-party origin**: third-party (URL/zip/git) records source, commit and hash,
  is verified against the lock at every load (tamper → refuse), gets a restricted default
  grant and always shows an install review. Signature verification is a later step; leave
  the field.
- Built-in skills (names with dots) cannot be shadowed.

## 4. Capabilities — enforced at call time by the runtime

The manifest only *requests* capabilities; the effective grant is request ∩ user grant/mode.
Every call is checked by the daemon broker or by the OS sandbox, logged, and denials are
returned as clear errors (`denied: fs.write /Users/x/Desktop — outside workspace grant`).

| Capability | Scope | Enforced by |
|---|---|---|
| `browser.tabs` / `browser.evaluate` / `browser.input` | site match patterns | daemon broker + extension (tab ownership, redirect checks) |
| `browser.userScripts` | site match patterns | extension `chrome.userScripts` registration scoped to matches |
| `computer.observe` / `computer.input` | app bundle IDs | daemon broker → native background input rules (AGENTS.md) |
| `fs.read` / `fs.write` | workspace + skill data dir by default; extra paths by grant | OS sandbox (Seatbelt profile) |
| `net` | host list | broker `ctx.fetch` (direct sockets denied by OS sandbox) |
| `shell` | Developer mode or explicit grant; cwd inside workspace | OS sandbox applies to all child processes |
| `media` | ffmpeg/ffprobe/sips via shell or broker helper | as shell / broker |
| `storage` | per-skill KV + data dir | broker / fs |
| `ui` | notify, preview card, declarative buttons | broker |
| `schedule` / `events` | timers, page events, file watch | daemon scheduler; Strict requires approval |
| `downloads` | Downloads/1Act/<skill> | extension |

## 5. Real isolation mechanism

Run each skill in a **separate child process under macOS Seatbelt** (`sandbox-exec` with a
generated profile), the same OS mechanism Codex CLI uses for its sandbox (see openai/codex
`codex-rs/core/src/seatbelt.rs`, Apache-2.0 — study, cite, do not copy private runtime):
- deny by default; allow read of the Node runtime and system libs, the skill dir and workspace;
  allow write only to workspace, skill data dir and a per-run tmp dir;
- deny outbound network except the Unix socket to the daemon broker;
- allow process exec only when `shell` is granted; children inherit the sandbox;
- inside the process, skill code may use Node fs/child_process freely — the OS enforces.
Plus resource limits (timeout, memory) and kill on cancel. Browser/computer/net/UI go only
through the broker. Document the residual risks (Seatbelt deprecated-but-functional; TCC is
per-app so broker must not lend 1Act's TCC rights beyond the grant).

## 6. Dynamic page scripts (chrome.userScripts) — now, not later

Research and cite Tampermonkey (MV3 behaviour, docs), ScriptCat (GPL-3.0, ideas only) and
Browsentic (Apache-2.0) implementations. Use `chrome.userScripts.register` /
`configureWorld({messaging:true})` / `execute` in the USER_SCRIPT world with a small `act.*`
API bridging to the skill's daemon side. Requires the user's per-extension "Allow User Scripts"
toggle (Chrome ≥ 138; this Mac has 158) — detect and explain; fall back to declarative buttons
and CDP one-shot evaluate when off. Store policy: userScripts code must be user-provided /
user-installed, not served by us; single purpose must cover it; note the existing `debugger`
permission as a review risk. Scripts are scoped to the skill's granted sites.

## 7. Logs, audit, lifecycle

- Execution log per run (`~/.1act/logs/skills/<name>.jsonl`): version, caller session, args
  digest, capabilities used, denials, duration, result/error.
- Permission audit log: grants, escalation requests/answers, mode changes, third-party installs.
- CLI: `1act skill new|run|test|logs|publish|install|versions|rollback|pause|resume|remove`,
  `1act policy show|set (TTY only)|grant (TTY/app only)`.

## 8. Acceptance

In a user-authorised dev workspace (one-time grant, Auto or Developer mode), an independent AI
that has only read the docs creates a skill from zero, installs/runs it, tests it, modifies it
and reruns until done — no extension rebuild, no 1Act restart, no repeated approval. Also verify:
writes outside the workspace, undeclared hosts/sites, shell without grant, and attempts to edit
the policy/grant are blocked and logged; Strict mode requires approval for a new version.
