export { parseTikTokUrl, resolveTikTokSnapshot } from './media/sites/tiktok-data.js';
import { runMedia } from './media/registry.js';
export const resolveTikTokMedia = input => runMedia('resolve', input, {}, { expectedSite: 'tiktok' });
export const downloadTikTokMedia = input => runMedia('download', input, {}, { expectedSite: 'tiktok' });
