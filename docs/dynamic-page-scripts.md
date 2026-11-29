# Dynamic page scripts

Design v3 trusts local skills with the user's permissions. Page scripts run in USER_SCRIPT
worlds; an ordinary web page cannot call the local skill dispatcher. Chrome must allow
1Act's userScripts permission (chrome://extensions → 1Act Details → Allow User Scripts).

A skill may describe its browser integration alongside its page-script file, for example:

```json
{
  "name": "page-helper",
  "description": "Adds the user's page helper to example.com",
  "capabilities": ["browser.userScripts"],
  "pageScripts": [{ "id": "helper", "matches": ["https://example.com/*"], "file": "page.js" }]
}
```

`capabilities`/`pageScripts` here are illustrative declarations for the daemon integration,
not fields parsed by this extension. They describe usage, not grants or restrictions. The
daemon reads `page.js` from the skill and supplies its contents as `js`:

```js
import { UserScriptsClient } from './src/user-scripts-client.mjs';
const pages = new UserScriptsClient(extensionBridge);
const dispose = pages.serve(async ({ skill, operation, args, pageUrl, tabId }) => {
  // Dispatch as the named local skill, validate the operation arguments, and log the call.
  return dispatchSkillOperation(skill, operation, args, { pageUrl, tabId });
});
await pages.register({ skill: 'page-helper', scripts: [{
  id: 'helper', matches: ['https://example.com/*'], js: pageScriptFileContents,
}] });
// page.js body: document.documentElement.dataset.helper = 'ready';
//              await act.notify('Helper ready');
await pages.execute({ skill: 'page-helper', tabId: numericTabId,
  code: 'return await act.storage.get("last-result");' });
await pages.unregister({ skill: 'page-helper' }); // Required on pause/remove.
dispose();
```

Scripts get lexical `act.call(operation,args)`, `act.notify(text)`, and
`act.storage.get(key)/set(key,value)`. Do not pass page-provided strings as operation names
or executable code. Code is an async function body; return a value explicitly. Registration
runs on subsequent matching navigation, while execute runs once in the named tab.

Persistent registration cannot run while Chrome's toggle is off. One-shot execution can
return `{fallback:'cdp',result}` through 1Act's debugger transport; this fallback provides
DOM access without `act`. Other failures propagate. Full API details, evidence, Store policy
notes, limitations and parent live-test steps are in
[the investigation](investigations/2026-11-29-user-scripts.md).

The skill-facing input/return contracts and a complete `main.mjs` example are in
[dynamic skills](dynamic-skills.md#browser-userscripts-contract). Setup card 4 opens
the extension details in a background tab; after the user enables the toggle,
the extension restores persisted scripts automatically and notifies the daemon.
