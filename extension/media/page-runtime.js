import { domMedia, inTab } from "./blocks.js";
export async function waitForPage(tabId, { url, inspect } = {}) {
  return new Promise((resolve, reject) => {
    let done = false, checking = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer); clearInterval(poll);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      error ? reject(error) : resolve();
    };
    const check = async () => {
      if (done || checking) return;
      checking = true;
      try {
        const tab = await chrome.tabs.get(tabId);
        // A newly created tab may report complete for its initial about:blank document.
        if (tab.status !== 'complete' || (url && (!tab.url || tab.url === 'about:blank' || tab.pendingUrl))) return;
        if (inspect) {
          const page = await inspect();
          // tab.url is Chrome's committed redirect target; pin the document to that URL.
          if (page?.url !== tab.url || page.readyState !== 'complete') return;
          if (new URL(page.url).origin !== new URL(url).origin && !/^https?:/.test(page.url)) return;
        }
        finish();
      } catch (error) {
        // Contexts disappear during navigation. Removal/timeout still fail the wait.
        if (!inspect) finish(error);
      } finally { checking = false; }
    };
    const updated = (id) => { if (id === tabId) void check(); };
    const removed = (id) => { if (id === tabId) finish(new Error('Media background tab was closed.')); };
    const timer = setTimeout(() => finish(new Error('Media page timed out (login, challenge or network restriction).')), 25_000);
    const poll = setInterval(() => { void check(); }, 50);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    void check();
  });
}

export async function withPage(url, action) {
  // Never reuse/claim a user or another agent's tab, activate a tab or focus a window.
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await chrome.tabs.update(tab.id, { muted: true });
    await waitForPage(tab.id);
    const snapshot = await inTab(tab.id, () => ({
      url: location.href,
      universal: document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent,
      sigi: document.getElementById('SIGI_STATE')?.textContent,
    }));
    return await action({ snapshot, tabId: tab.id, domMedia: () => inTab(tab.id, domMedia) });
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

