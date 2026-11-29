import { domMedia, inTab } from "./blocks.js";
export async function waitForPage(tabId) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      error ? reject(error) : resolve();
    };
    const updated = (id, change) => { if (id === tabId && change.status === 'complete') finish(); };
    const removed = (id) => { if (id === tabId) finish(new Error('Media background tab was closed.')); };
    const timer = setTimeout(() => finish(new Error('Media page timed out (login, challenge or network restriction).')), 25_000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') finish(); }, finish);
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

