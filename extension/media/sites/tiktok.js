import { parseTikTokUrl, resolveTikTokSnapshot } from './tiktok-data.js';

export const tiktok = Object.freeze({
  name: 'tiktok', site: 'TikTok', sites: ['tiktok.com'], kinds: ['video'],
  needsPage: true,
  match(input) {
    try { const host = new URL(input).hostname; return host === 'tiktok.com' || host.endsWith('.tiktok.com'); } catch { return false; }
  },
  id: input => parseTikTokUrl(input).id,
  pageUrl: input => parseTikTokUrl(input).url,
  resolve(input, page) {
    if (parseTikTokUrl(page.snapshot.url || input).id !== parseTikTokUrl(input).id) throw new Error('TikTok redirected away from the requested video.');
    const result = resolveTikTokSnapshot(input, page.snapshot);
    result.items = result.items.map(item => ({ ...item, needsPageContext: true, variants: [{ url: item.url, mime: 'video/mp4' }] }));
    return result;
  },
  policy(result) {
    const permission = result.permission;
    if (!permission?.allowed || ![permission.item, permission.author].some(v => v === 0) || [permission.item, permission.author].some(v => v !== null && v !== 0)) {
      throw new Error('TikTok creator downloadSetting must explicitly allow Save video.');
    }
  },
});
