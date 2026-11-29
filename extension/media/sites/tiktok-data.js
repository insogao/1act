import { pageJson } from "../blocks.js";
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
  let scope;
  try { scope = pageJson(null, ["__DEFAULT_SCOPE__", "webapp.video-detail"], snapshot.universal || "{}"); } catch { throw unavailable(); }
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

