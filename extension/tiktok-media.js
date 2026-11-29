/**
 * TikTok single-video saves. Hydration paths/downloadAddr follow yt-dlp's Unlicense
 * extractor: https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/tiktok.py
 * Page fetch -> Blob -> downloads follows sixem/tiktok-download-buttons (MIT):
 * https://github.com/sixem/tiktok-download-buttons/blob/main/src/content/download/execute/execute-chromium.ts
 * See THIRD_PARTY_NOTICES.md. Independently written; no playback/no-watermark fallback,
 * challenge solving, private access or bulk crawling. Unknown permission fails closed.
 */
export function parseTikTokUrl(input) {
  let u;
  try { u = new URL(String(input)); } catch { /* handled below */ }
  const match = u?.pathname.match(/^\/@([\w.-]+)\/video\/(\d{5,25})\/?$/);
  if (!u || u.protocol !== 'https:' || !['www.tiktok.com', 'tiktok.com'].includes(u.hostname) || u.port || u.username || u.password || !match) {
    throw new Error('Expected a full HTTPS TikTok video URL: https://www.tiktok.com/@user/video/id (short links unsupported).');
  }
  return { id: match[2], url: `https://www.tiktok.com/@${match[1]}/video/${match[2]}` };
}

export function resolveTikTokSnapshot(input, snapshot) {
  const { id, url: pageUrl } = parseTikTokUrl(input);
  const unavailable = () => new Error(`TikTok video ${id} is unavailable (private, removed, restricted, login/challenge or missing page data).`);
  const parse = (text) => { try { return JSON.parse(text || '{}'); } catch { throw unavailable(); } };
  const scope = parse(snapshot.universal).__DEFAULT_SCOPE__?.['webapp.video-detail'];
  let item, author;
  if (scope) {
    if (scope.statusCode !== 0) throw unavailable();
    item = scope.itemInfo?.itemStruct;
    author = item?.author;
  } else {
    const sigi = parse(snapshot.sigi);
    item = sigi.ItemModule?.[id];
    author = typeof item?.author === 'string' ? sigi.UserModule?.users?.[item.author] : item?.author;
  }
  if (!item || String(item.id) !== id || item.privateItem || item.secret || item.forFriend || item.authorPrivate || item.takeDown || author?.privateAccount || author?.secret) throw unavailable();
  // TikTok web author.downloadSetting: 0 = enabled, 3 = disabled. An item-level
  // downloadSetting, when present, must ALSO be 0. Do not infer permission from
  // a playable URL or an absent flag. See docs/investigations/2026-11-29-tiktok-media.md.
  const settings = [item.downloadSetting, author?.downloadSetting].filter((x) => x !== undefined);
  if (!settings.length) throw new Error(`TikTok video ${id}: download permission is unknown; Save video must be enabled.`);
  if (settings.some((x) => x !== 0)) throw new Error(`TikTok video ${id}: creator downloads are disabled or restricted (Save video unavailable).`);
  let address = item.video?.downloadAddr;
  if (address && typeof address === 'object') address = address.url;
  let cdn;
  try { cdn = new URL(address); } catch { /* fail below */ }
  if (!cdn || cdn.protocol !== 'https:' || cdn.username || cdn.password || cdn.port || !['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'tiktokv.com', 'byteoversea.com', 'ibytedtos.com'].some((host) => cdn.hostname === host || cdn.hostname.endsWith(`.${host}`))) {
    throw new Error(`TikTok video ${id}: no supported download address; playback URLs are not used as a fallback.`);
  }
  const user = String(author?.uniqueId || 'tiktok').replace(/[^\w.-]/g, '_').slice(0, 80);
  return { id, user, text: item.desc || '', pageUrl, permission: { allowed: true, source: 'downloadSetting', item: item.downloadSetting ?? null, author: author?.downloadSetting ?? null }, items: [{ kind: 'video', url: cdn.href, filename: `${user}_${id}.mp4` }] };
}

async function waitForPage(tabId) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      error ? reject(error) : resolve();
    };
    const updated = (id, change) => { if (id === tabId && change.status === 'complete') finish(); };
    const removed = (id) => { if (id === tabId) finish(new Error('TikTok background tab was closed.')); };
    const timer = setTimeout(() => finish(new Error('TikTok page timed out (login, challenge or network restriction).')), 25_000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') finish(); }, finish);
  });
}

async function inTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func, args });
  if (!results[0] || results[0].error) throw new Error('TikTok page context is unavailable.');
  return results[0].result;
}

async function withVideo(input, action) {
  const { url } = parseTikTokUrl(input);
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
    if (parseTikTokUrl(snapshot.url).id !== parseTikTokUrl(url).id) throw new Error('TikTok redirected away from the requested video.');
    return await action(resolveTikTokSnapshot(url, snapshot), tab.id);
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

export function resolveTikTokMedia(input) {
  return withVideo(input, (resolved) => resolved);
}

function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (file, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(changed);
      error ? reject(error) : resolve(file);
    };
    const inspect = () => chrome.downloads.search({ id: downloadId }).then(([file]) => {
      if (file?.state === 'complete') finish({ state: 'complete', path: file.filename });
      else if (file?.state === 'interrupted') finish(null, new Error(`TikTok download interrupted: ${file.error || 'unknown error'}`));
    }, (e) => finish(null, e));
    const changed = (delta) => { if (delta.id === downloadId && delta.state) inspect(); };
    const timer = setTimeout(() => {
      chrome.downloads.cancel(downloadId).catch(() => {});
      finish(null, new Error('TikTok download timed out and was canceled.'));
    }, 90_000);
    chrome.downloads.onChanged.addListener(changed);
    inspect(); // Also handles completion before listener registration.
  });
}

export function downloadTikTokMedia(input) {
  return withVideo(input, async (resolved, tabId) => {
    const item = resolved.items[0];
    const blob = await inTab(tabId, async (url, pageUrl) => {
      // Browser supplies cookies and Referer. No forbidden Cookie/Referer header
      // injection and no extension-origin fetch (which loses the page context).
      try {
        const response = await fetch(url, { credentials: 'include', referrer: pageUrl, signal: AbortSignal.timeout(35_000) });
        if (!response.ok || !/^video\/mp4(?:;|$)/i.test(response.headers.get('content-type') || '')) {
          await response.body?.cancel();
          return { error: `TikTok download GET failed: HTTP ${response.status}, expected video/mp4.` };
        }
        const data = await response.blob();
        if (!data.size) return { error: 'TikTok returned an empty video.' };
        return { url: URL.createObjectURL(data), bytes: data.size };
      } catch (error) { return { error: `TikTok page fetch failed (cookies, CORS or expired URL): ${error.message}` }; }
    }, [item.url, resolved.pageUrl]);
    if (!blob?.url) throw new Error(blob?.error || 'TikTok did not return a video blob.');
    try {
      const downloadId = await chrome.downloads.download({ url: blob.url, filename: `1Act/TikTok/${item.filename}`, conflictAction: 'uniquify', saveAs: false });
      const result = await waitForDownload(downloadId);
      return { id: resolved.id, user: resolved.user, permission: resolved.permission, files: [{ ...item, downloadId, bytes: blob.bytes, ...result }] };
    } finally {
      await inTab(tabId, (url) => URL.revokeObjectURL(url), [blob.url]).catch(() => {});
    }
  });
}
