// Reusable media blocks. Browser globals are accessed only when a block is called.
export function selectBestVariant(item) {
  const pixels = v => { const m = v.url?.match(/\/(\d+)x(\d+)\//); return (v.width || Number(m?.[1]) || 0) * (v.height || Number(m?.[2]) || 1); };
  const variants = (item.variants || []).filter(v => {
    try { if (!['https:', 'http:'].includes(new URL(v.url).protocol)) return false; } catch { return false; }
    return item.kind === 'photo' || (v.mime || v.content_type || v.type) === 'video/mp4';
  }).sort((a, b) => item.kind === 'photo' ? Number(!!b.original) - Number(!!a.original) || pixels(b) - pixels(a) : (b.bitrate || 0) - (a.bitrate || 0) || pixels(b) - pixels(a));
  if (!variants.length) throw new Error('No supported downloadable media variant.');
  return { ...variants[0], bitrate: variants[0].bitrate || 0 };
}

export async function fetchJson(urlTemplate, values = {}, { response = false } = {}) {
  const url = urlTemplate.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(values[key] ?? ''));
  const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20_000) });
  if (response) return res; // Site decoders can preserve detailed HTTP error semantics.
  if (!res.ok) throw new Error(`Media JSON request failed: HTTP ${res.status}`);
  return res.json();
}

export function pageJson(selector, path = [], text) {
  const value = JSON.parse(text ?? document.querySelector(selector)?.textContent ?? '{}');
  return (Array.isArray(path) ? path : path.split('.')).reduce((node, key) => node?.[key], value);
}

// Self-contained for chrome.scripting.executeScript. Never resolves blob/HLS/DRM.
export function domMedia() {
  return [...document.querySelectorAll('img, video')].flatMap((node, index) => {
    const url = node.currentSrc || node.src;
    let parsed;
    try { parsed = new URL(url); } catch { return []; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return [];
    const kind = node.tagName.toLowerCase() === 'img' ? 'photo' : 'video';
    if (kind === 'video' && !/\.mp4$/i.test(parsed.pathname)) return [];
    const ext = kind === 'video' ? 'mp4' : parsed.pathname.match(/\.(jpg|jpeg|png|webp)$/i)?.[1];
    if (!ext) return [];
    return [{ kind, variants: [{ url, mime: kind === 'video' ? 'video/mp4' : undefined }], filename: `media_${index + 1}.${ext}` }];
  });
}
export function networkMedia() { throw new Error('Network media sniffing is not implemented (phase 2).'); }

export function safeSubdir(value) {
  if (typeof value !== 'string' || !value || value.split('/').some(p => !p || p === '.' || p === '..' || /[\\\x00-\x1f:]/.test(p))) throw new Error('Invalid media download subdir.');
  return value;
}
export function waitForDownload(downloadId, { timeoutMs = 120_000, api = chrome.downloads } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (file, error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); api.onChanged.removeListener(changed);
      error ? reject(error) : resolve(file);
    };
    const inspect = () => Promise.resolve(api.search({ id: downloadId })).then(([file]) => {
      if (file?.state === 'complete') finish({ state: 'complete', path: file.filename });
      else if (file?.state === 'interrupted') finish(null, new Error(`Media download interrupted: ${file.error || 'unknown error'}`));
    }, error => finish(null, error));
    const changed = delta => { if (delta.id === downloadId && delta.state) inspect(); };
    const timer = setTimeout(() => { api.cancel?.(downloadId).catch(() => {}); finish(null, new Error('Media download timed out and was canceled.')); }, timeoutMs);
    api.onChanged.addListener(changed);
    inspect(); // Handles completion between download() and listener registration.
  });
}

// Serialized into the isolated page world: cookies/Referer supplied by the browser.
export async function pageBlob(url, pageUrl) {
  try {
    const response = await fetch(url, { credentials: 'include', referrer: pageUrl, signal: AbortSignal.timeout(35_000) });
    if (!response.ok || !/^video\/mp4(?:;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      return { error: `Media download GET failed: HTTP ${response.status}, expected video/mp4.` };
    }
    const data = await response.blob();
    if (!data.size) return { error: 'Page returned an empty video.' };
    return { url: URL.createObjectURL(data), bytes: data.size };
  } catch (error) { return { error: `Page fetch failed (cookies, CORS or expired URL): ${error.message}` }; }
}

export async function inTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func, args });
  if (!results[0] || results[0].error) throw new Error('Media page context is unavailable.');
  return results[0].result;
}

export async function saveMedia(resolved, { subdir, kinds, wait = true } = {}, page = {}) {
  const directory = safeSubdir(subdir || `1Act/${resolved.site || 'Generic'}`);
  const wanted = resolved.items.filter(item => !kinds || kinds.includes(item.kind));
  if (!wanted.length) throw new Error('No matching downloadable media.');
  if (resolved.adapter === null && wanted.length !== 1) throw new Error('Generic media download is ambiguous; request a page with one media item (no bulk saves).');
  const files = [];
  for (const item of wanted) {
    if (!item.filename || /[\/\\\x00-\x1f:]/.test(item.filename) || ['.', '..'].includes(item.filename)) throw new Error('Invalid media filename.');
    let blob;
    if (item.needsPageContext) {
      if (!page.tabId) throw new Error('Media requires its dedicated page context.');
      blob = await inTab(page.tabId, pageBlob, [item.url, resolved.pageUrl]);
      if (!blob?.url) throw new Error(blob?.error || 'Page did not return a video blob.');
    }
    try {
      const downloadId = await chrome.downloads.download({ url: blob?.url || item.url, filename: `${directory}/${item.filename}`, conflictAction: 'uniquify', saveAs: false });
      // Blob ownership requires terminal completion before its tab is closed.
      const result = wait || blob ? await waitForDownload(downloadId, { timeoutMs: resolved.adapter === 'tiktok' ? 90_000 : 120_000 }) : { state: 'in_progress' };
      files.push({ ...item, downloadId, ...(blob && { bytes: blob.bytes }), ...result });
    } finally {
      if (blob) await inTab(page.tabId, url => URL.revokeObjectURL(url), [blob.url]).catch(() => {});
    }
  }
  const { items, ...metadata } = resolved;
  return { ...metadata, files };
}
