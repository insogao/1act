// Opt-in network smoke test. Run once; no browser, credentials, retries, or downloads.
import { resolveXMedia } from '../extension/x-media.js';
const cases = [
  ['photo', 'https://x.com/NASA/status/2060452257406005586'],
  ['four photos', 'https://x.com/nice_two/status/1464100253297168403'],
  ['GIF', 'https://x.com/kirawontmiss/status/1932187590955823235'],
  ['mixed', 'https://x.com/oshtru/status/1577855540407197696'],
  ['quote', 'https://x.com/StarfieldGame/status/1546865270710566918'],
  ['video', 'https://x.com/NASA/status/2125641758432284978'],
  ['no media', 'https://x.com/i/web/status/1324595039742222337'],
  ['deleted', 'https://x.com/i/web/status/83659275024601088'],
  ['sensitive upstream fixture', 'https://x.com/Rizdraws/status/1575199173472927762'],
  ['invalid', 'https://example.org/status/123456789'],
];
for (const [type, url] of cases) {
  try {
    const { items } = await resolveXMedia(url);
    const checks = [];
    for (const item of items) {
      const response = await fetch(item.url, { method: 'HEAD', credentials: 'omit', signal: AbortSignal.timeout(20_000) });
      checks.push({ ...item, status: response.status, contentType: response.headers.get('content-type') });
    }
    console.log(JSON.stringify({ type, url, checks }));
  } catch (error) {
    console.log(JSON.stringify({ type, url, error: error.message }));
  }
}
