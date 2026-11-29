# Working on 1Act

Read `docs/development.md` and `docs/investigations/2026-11-29-computer-browser-use.md` before changing input, previews, permissions, or installation. `HANDOFF_FOR_CODEX.md` contains historical hypotheses; it is not proof of current behavior.

- Ordinary native actions must stay in the background. Do not activate/raise the target, post global HID input, or switch tools to force a foreground fallback. Unsupported or ambiguous targets must fail before input. The user's explicit Focus gesture is a separate action. Exception (product decision): `requestUserTakeover` brings that tab and its Chrome window to the front by default, because the user must act now (opt out: `ONEACT_TAKEOVER_AUTO_FOCUS=0`).
- Bind previews to a known GUI caller/host. Do not use a global floating panel or bind an arbitrary foreground app. Preserve explicit host choices and user dismissal. Cross-process following is not true embedding inside Codex.
- Report which runtime performed each action: 1Act's CLI/MCP/extension versus Codex's built-in CUA. Read-only native CUA observations may affect the environment; repeat important tests with an isolated target PID and without native CUA participation.
- A foreground PID check alone does not detect overlapping windows. Native tests need independent window-order observation, a valid visible host, fresh heartbeat and effective sample coverage. Stop and record an intrusion; do not hide a failure by weakening the observer.
- Launch the disposable `.regular` fixture through LaunchServices in the background. Keep its native runtime/socket isolated so tests do not hide or reset the user's production preview. Do not terminate user applications.
- Preserve investigation evidence, including failed hypotheses and counterexamples. Add version/hash, command, expected/actual results and confidence. Update the open-issue ledger when a result is verified.
- Do not copy or depend on OpenAI's private installed runtime. Local read-only investigation is permitted by this task; separately written implementation must cite independent public sources and retain applicable licenses.
- Keep user screenshots, private installation contents and credentials out of Git. `docs/investigations/private/` and `test-results/` are intentionally ignored. Only inspected, safe evidence summaries and screenshots of the project's own public-page preview belong in committed docs.
- Browser default sessions are not complete per-chat isolation. Avoid disturbing tabs or tasks owned by another agent, and do not claim that isolation is implemented.

For input/targeting changes, build/sign and run the relevant native regression. For preview changes, run `npm run test:ui`. Run `npm test` for API/bridge regressions. Do not reset TCC or approve system security prompts automatically; first-time permission testing needs a suitable user-controlled environment.
