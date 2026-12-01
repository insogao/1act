import { selectBestVariant, fetchJson } from "../blocks.js";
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
  if (/^\d{1,25}$/.test(raw)) return raw;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !/^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return null;
    return url.pathname.match(/^\/(?:[A-Za-z0-9_]+|i\/web)\/status(?:es)?\/(\d{1,25})(?:\/(?:photo|video)\/\d+)?\/?$/i)?.[1] || null;
  } catch { return null; }
}

/** Token expected by the embed endpoint (same formula as react-tweet). */
function syndicationToken(id) {
  return ((Number(id) / 1e15) * Math.PI).toString(6 ** 2).replace(/(0+|\.)/g, "");
}

function originalImage(url) {
  const u = new URL(url);
  // Both the legacy .jpg:large spelling and ?format=png&name=small occur in X data.
  u.pathname = u.pathname.replace(/:(?:orig|large|medium|small|thumb)$/, "");
  const pathExt = u.pathname.match(/\.(jpg|jpeg|png|webp)$/i)?.[1];
  const format = (pathExt || u.searchParams.get("format") || "jpg").toLowerCase();
  const ext = format === "jpeg" ? "jpg" : format;
  if (!/^(jpg|png|webp)$/.test(ext)) throw new Error(`Unsupported X image format: ${format}`);
  if (pathExt) u.pathname = u.pathname.replace(/\.(jpg|jpeg|png|webp)$/i, "");
  u.searchParams.set("format", ext);
  u.searchParams.set("name", "orig");
  return { url: u.toString(), ext };
}

const UNAVAILABLE = "removed, protected, or sensitive/age-restricted; the public embed endpoint does not distinguish these cases";

function checkPost(data, id) {
  if (!data || typeof data !== "object" || !Object.keys(data).length) {
    throw new Error(`X post ${id} is unavailable (${UNAVAILABLE}).`);
  }
  if (data.__typename === "TweetTombstone") throw new Error(`X post ${id} is unavailable (tombstoned; ${UNAVAILABLE}).`);
  if (data.__typename === "TweetUnavailable") {
    if (data.reason === "Protected") throw new Error(`X post ${id} is protected; public media resolution requires a public post.`);
    if (/^Nsfw/.test(data.reason || "")) throw new Error(`X post ${id} is sensitive or age-restricted and requires login. No authenticated fallback is used.`);
    throw new Error(`X post ${id} is unavailable (${UNAVAILABLE}).`);
  }
  if (data.user?.protected) throw new Error(`X post ${id} is protected; public media resolution requires a public post.`);
}

function postMedia(data, requestedId, fromQuote = false) {
  const sourcePostId = String(data.id_str || requestedId);
  const user = (data.user?.screen_name || "x").replace(/[^A-Za-z0-9_]/g, "_");
  // Independent implementation informed by:
  // Media Harvest (MPL-2.0): MP4 ranking, GIF classification and availability checks
  // https://github.com/EltonChou/TwitterMediaHarvest/blob/main/src/libs/XApi/parsers/tweetMedia.ts
  // yt-dlp (Unlicense): main + quoted media traversal and syndication limitations
  // https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/twitter.py
  // react-tweet (MIT): mediaDetails, photos, video and quoted_tweet response shapes
  // https://github.com/vercel/react-tweet/tree/main/packages/react-tweet/src/api/types
  // No implementation blocks copied from Media Harvest or yt-dlp.
  let media = Array.isArray(data.mediaDetails) ? data.mediaDetails : [];
  if (!media.length) {
    // A video's photos are thumbnails, so use photos only when there is no video.
    media = data.video ? [{ type: data.video.contentType === "gif" ? "animated_gif" : "video", video_info: data.video, ext_media_availability: data.video.mediaAvailability }] :
      (data.photos || []).map(p => ({ type: "photo", media_url_https: p.url }));
  }
  return media.map((m, i) => {
    if (m.ext_media_availability?.status === "Unavailable") {
      throw new Error(`X post ${sourcePostId} media ${i + 1} is unavailable (removed or restricted).`);
    }
    const stem = fromQuote ? `${user}_${requestedId}_quote_${sourcePostId}` : `${user}_${requestedId}`;
    const filename = `${stem}${media.length > 1 ? `_${i + 1}` : ""}`;
    const provenance = { fromQuote, sourcePostId };
    if (m.type === "video" || m.type === "animated_gif") {
      const variants = (m.video_info?.variants || []).map(v => ({ ...v, url: v.url || v.src, mime: v.content_type || v.type }));
      let best;
      try { best = selectBestVariant({ kind: m.type, variants }); } catch {}
      if (!best) throw new Error(`X post ${sourcePostId} media ${i + 1} has no downloadable MP4 variant (restricted or streaming-only).`);
      return { kind: m.type, variants, ...best, filename: `${filename}.mp4`, ...provenance };
    }
    if (m.type === "photo" && m.media_url_https) {
      const image = originalImage(m.media_url_https);
      return { kind: "photo", variants: [{ url: image.url, original: true }], url: image.url, filename: `${filename}.${image.ext}`, ...provenance };
    }
    throw new Error(`X post ${sourcePostId} media ${i + 1} has an unsupported or incomplete media format.`);
  });
}

/** Resolves public post media, including quoted media marked with fromQuote/sourcePostId. */
export async function resolveXMedia(input) {
  const id = parseXPostId(input);
  if (!id) throw new Error(`Not an X post URL or id: ${input}`);
  const url = `${SYNDICATION_URL}?id=${id}&token=${syndicationToken(id)}&lang=en`;
  let res;
  try { res = await fetchJson(url, {}, { response: true }); }
  catch (error) { throw new Error(`X public embed request failed for post ${id}: ${error.message}`); }
  if ([401, 403, 404].includes(res.status)) throw new Error(`X post ${id} is unavailable (HTTP ${res.status}; ${UNAVAILABLE}).`);
  if (!res.ok) throw new Error(`X embed endpoint returned HTTP ${res.status} for post ${id}.`);
  let data;
  try { data = await res.json(); }
  catch { throw new Error(`X embed endpoint returned invalid JSON for post ${id}.`); }
  checkPost(data, id);
  const items = postMedia(data, id);
  if (data.quoted_tweet) {
    checkPost(data.quoted_tweet, data.quoted_tweet.id_str || id);
    items.push(...postMedia(data.quoted_tweet, id, true));
  }
  if (!items.length) {
    if (data.possibly_sensitive || data.quoted_tweet?.possibly_sensitive) {
      throw new Error(`X post ${id} has no publicly downloadable media; sensitive or age-restricted media may require login. No authenticated fallback is used.`);
    }
    throw new Error(`X post ${id} has no downloadable media in its public embed data (including its quote).`);
  }
  return { id, user: data.user?.screen_name || "x", text: data.text || "", items };
}

