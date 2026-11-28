/**
 * X (Twitter) media resolution & download for 1Act.
 *
 * Approach follows the common pattern of existing X/Twitter video-downloader extensions:
 * resolve a post's media from its public embed data and hand the best mp4 / original image to
 * Chrome's download manager. The embed endpoint and its token formula are the ones used by
 * Vercel's MIT-licensed `react-tweet` (https://github.com/vercel/react-tweet).
 *
 * Scope: one user-initiated post at a time; public posts only; no bulk crawling, no DRM or
 * access-control circumvention. Posts the embed endpoint does not serve (protected, removed,
 * some age-restricted) fail with a clear error instead of falling back to anything else.
 */

const SYNDICATION_URL = "https://cdn.syndication.twimg.com/tweet-result";

/** Extracts the numeric post id from an x.com / twitter.com status URL or a bare id. */
export function parseXPostId(input) {
  const raw = String(input || "").trim();
  if (/^\d{5,25}$/.test(raw)) return raw;
  const m = raw.match(/(?:x|twitter)\.com\/(?:[^/]+|i\/web)\/status(?:es)?\/(\d{5,25})/i);
  return m ? m[1] : null;
}

/** Token expected by the embed endpoint (same formula as react-tweet). */
function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(6 ** 2).replace(/(0+|\.)/g, "");
}

function bestMp4(variants = []) {
  const mp4 = variants.filter((v) => (v.content_type || v.type) === "video/mp4" && (v.url || v.src));
  mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  return mp4[0] ? { url: mp4[0].url || mp4[0].src, bitrate: mp4[0].bitrate || 0 } : null;
}

function originalImageUrl(url) {
  try {
    const u = new URL(url);
    const ext = (u.pathname.match(/\.(jpg|jpeg|png|webp)$/i) || [])[1];
    if (ext) {
      u.pathname = u.pathname.replace(/\.(jpg|jpeg|png|webp)$/i, "");
      u.searchParams.set("format", ext.toLowerCase() === "jpeg" ? "jpg" : ext.toLowerCase());
    }
    u.searchParams.set("name", "orig");
    return u.toString();
  } catch {
    return url;
  }
}

/** Resolves a post into downloadable media items. */
export async function resolveXMedia(input) {
  const id = parseXPostId(input);
  if (!id) throw new Error(`Not an X post URL or id: ${input}`);
  const url = `${SYNDICATION_URL}?id=${id}&token=${syndicationToken(id)}&lang=en`;
  const res = await fetch(url, { credentials: "omit" });
  if (res.status === 404) throw new Error(`X post ${id} is not available from the public embed endpoint (removed, protected or restricted).`);
  if (!res.ok) throw new Error(`X embed endpoint returned HTTP ${res.status} for post ${id}.`);
  const data = await res.json();
  if (!data || data.__typename === "TweetTombstone") {
    throw new Error(`X post ${id} is unavailable (tombstoned).`);
  }

  const user = data.user?.screen_name || "x";
  const items = [];
  const media = data.mediaDetails || [];
  media.forEach((m, i) => {
    const n = media.length > 1 ? `_${i + 1}` : "";
    if (m.type === "video" || m.type === "animated_gif") {
      const best = bestMp4(m.video_info?.variants);
      if (best) items.push({ kind: m.type, url: best.url, bitrate: best.bitrate, filename: `${user}_${id}${n}.mp4` });
    } else if (m.type === "photo" && m.media_url_https) {
      const ext = (m.media_url_https.match(/\.(jpg|jpeg|png|webp)$/i) || [, "jpg"])[1].toLowerCase();
      items.push({ kind: "photo", url: originalImageUrl(m.media_url_https), filename: `${user}_${id}${n}.${ext === "jpeg" ? "jpg" : ext}` });
    }
  });
  // Single-video posts sometimes only expose `video` at the top level.
  if (!items.length && data.video?.variants) {
    const best = bestMp4(data.video.variants);
    if (best) items.push({ kind: "video", url: best.url, bitrate: best.bitrate, filename: `${user}_${id}.mp4` });
  }
  return { id, user, text: data.text || "", items };
}

function waitForDownload(downloadId, timeoutMs = 120_000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      resolve({ state: "in_progress" });
    }, timeoutMs);
    const listener = (delta) => {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === "complete" || delta.state.current === "interrupted") {
        clearTimeout(timer);
        chrome.downloads.onChanged.removeListener(listener);
        chrome.downloads.search({ id: downloadId }, (found) => {
          resolve({ state: delta.state.current, path: found?.[0]?.filename || null, error: found?.[0]?.error || null });
        });
      }
    };
    chrome.downloads.onChanged.addListener(listener);
  });
}

/**
 * Downloads a post's media through Chrome's download manager into Downloads/<subdir>/.
 * `kinds` filters item kinds (default: all). Waits for completion unless `wait` is false.
 */
export async function downloadXMedia(input, { subdir = "1Act/X", kinds = null, wait = true } = {}) {
  const resolved = await resolveXMedia(input);
  const wanted = resolved.items.filter((it) => !kinds || kinds.includes(it.kind));
  if (!wanted.length) {
    throw new Error(`X post ${resolved.id} has no ${kinds ? kinds.join("/") : "downloadable"} media.`);
  }
  const files = [];
  for (const it of wanted) {
    const downloadId = await chrome.downloads.download({
      url: it.url,
      filename: `${subdir.replace(/^\/+|\/+$/g, "")}/${it.filename}`,
      conflictAction: "uniquify",
      saveAs: false,
    });
    const result = wait ? await waitForDownload(downloadId) : { state: "in_progress" };
    files.push({ ...it, downloadId, ...result });
  }
  return { id: resolved.id, user: resolved.user, files };
}
