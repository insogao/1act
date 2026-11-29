import { parseXPostId, resolveXMedia } from './x-data.js';

export const x = Object.freeze({
  name: 'x', site: 'X', sites: ['x.com', 'twitter.com'],
  kinds: ['video', 'photo', 'animated_gif'],
  match(input) {
    if (/^\d{1,25}$/.test(String(input))) return true; // Legacy bare post ID.
    try { return /^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/i.test(new URL(input).hostname); } catch { return false; }
  },
  id: parseXPostId,
  resolve: input => resolveXMedia(input),
  policy(result) {
    // Decoder rejects protected/tombstoned/incomplete media; no authenticated fallback.
    if (!result.items.length) throw new Error('X public post has no media.');
  },
});
