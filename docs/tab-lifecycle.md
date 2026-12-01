# Browser tab lifetime and user takeover

Chrome leases live in extension `chrome.storage.session`, survive MV3 worker suspension
and daemon reconnects, and are scoped to the calling CLI agent session (`ONEACT_SESSION`
can choose it explicitly). This is tab ownership, not separate browser profiles or
per-chat cookie isolation. A second session cannot take a tab leased to another.

```js
const available = await cua.user.openTabs();
const tab = await cua.user.claimTab(available[0]); // does not regroup a user tab
// getTab(id) and getTab({url: exactUrl}) also explicitly claim a user tab.
await tab.close(); // {ok:true,released:true,closed:false}; user tab stays open
```

Only agent-created tabs can be physically closed. Unclaimed tabs cannot be navigated
or controlled through the extension RPC path. Explicitly claimed tabs can be navigated;
releasing them preserves their current state. Never claim tabs solely to clean them up.
Ownership and close use Chrome's tabs APIs and work on unscriptable URLs; inspection
may report unavailable on these pages while still returning a handle.

`1act turn-ended` closes unmarked agent tabs by default and releases user tabs. A
session also ends after 10 minutes without calls (`ONEACT_TURN_IDLE_MINUTES`). The
extension checks every 30 seconds, including when the daemon is disconnected. The
daemon also sweeps idle managed IAB tabs. `--keep-unmarked` opts out of explicit-turn
cleanup; `--close-unmarked` remains compatible. Skill-run tabs retain their existing
run-end cleanup.

`await tab.markDeliverable()` keeps an agent tab, ungroups it and releases ownership.
`await tab.markHandoff()` keeps it grouped with an amber `⏸ 需要你：…` group title.
Marks apply to one turn, latest wins. A handoff needs a fresh mark in a later turn to
survive that turn's cleanup (or the following idle period). User-origin tabs never
move groups, even when marked. User tabs are always released on turn end.

Optional agent hooks (documentation only; choose a stable ONEACT_SESSION so the
hook targets the same calling session): Claude Code's `Stop` hook or Codex's `notify`
command can run `~/.1act/bin/1act turn-ended`. Configure the command using the host's
current hook format; 1Act does not edit those configurations.

```js
await tab.requestUserTakeover('authentication', '需要你登录');
// Explain the required user step and end the agent turn, or wait:
const result = await tab.waitForUserTakeover({timeoutMs: 120000});
// {status: 'done'|'cancelled'|'timeout', url}
```

Reasons: `authentication`, `captcha`, `user_requested`, `other`. Requesting takeover
marks handoff and adds amber preview styling with visible 去处理 and 完成 buttons.
The preview remains bound to its existing GUI host and respects dismissal. 去处理
and clicking a native notification explicitly focus that exact Chrome tab/window.
Because the user must act now, requesting takeover brings that exact tab and its Chrome
window to the front automatically (the one deliberate exception to background-only
operation). Set `ONEACT_TAKEOVER_AUTO_FOCUS=0` in the daemon environment to keep it in the
background. Notifications use UNUserNotificationCenter only if permission
is already granted; denied/not-yet-granted authorization leaves the card available
and does not trigger a system prompt during an agent task.

完成 signals done. A URL change also signals done if the destination pathname does
not contain login/signin/auth/captcha/challenge. This is a heuristic: same-URL login
flows need 完成, unusual redirect flows should be verified by the agent. Closing the
tab or releasing its lease makes waiting return cancelled. Timeout does not cancel
or focus the tab. A wait keeps making session calls; for long user work end the turn
and reacquire the handoff tab on the next turn.

`tab.evaluate(expression, ...args)` accepts string expressions or functions, invokes
functions with JSON-serializable arguments and awaits promises. Example:
`await tab.evaluate(async prefix => prefix + document.title, 'Title: ')`.
Background Chrome scroll first uses `elementFromPoint` and the nearest scrollable
ancestor's `scrollBy({behavior:'instant'})`, falling back to CDP mouseWheel only when
page scrolling is unavailable. No focus or lifecycle emulation has been enabled;
lazy-loading behavior needs live validation.

Independent public API references (no private runtime dependency):
- https://developer.chrome.com/docs/extensions/reference/api/tabs (remove, update, ungroup)
- https://developer.chrome.com/docs/extensions/reference/api/storage (session storage)
- https://developer.chrome.com/docs/extensions/reference/api/alarms (idle sweep)
- https://developer.apple.com/documentation/usernotifications/unusernotificationcenter
