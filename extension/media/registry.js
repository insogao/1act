import { x } from './sites/x.js';
import { tiktok } from './sites/tiktok.js';
import { selectBestVariant, saveMedia } from './blocks.js';
import { withPage } from './page-runtime.js';

// Bundled only: MV3 never downloads/executes remote adapter code. Phase 2 user
// adapters belong in a daemon-side registry, never appended from untrusted pages.
const adapters = Object.freeze([x, tiktok]);
export const findAdapter = url => adapters.find(adapter => adapter.match(url));
export const listSites = () => adapters.map(({ name, sites, kinds }) => ({ name, sites: [...sites], kinds: [...kinds] }));

export async function runMedia(operation, input, options = {}, context = {}) {
  if (!['resolve', 'download'].includes(operation)) throw new Error('Unknown media operation.');
  if (typeof input !== 'string' || !input.trim()) throw new Error('Expected one media URL.');
  const adapter = findAdapter(input);
  if (context.expectedSite && adapter?.name !== context.expectedSite) throw new Error(`Expected ${context.expectedSite} media URL.`);
  if (!adapter) {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Expected an HTTP(S) media page URL.');
  }
  // Locate before touching a page; claiming a site is final, even if its ID fails.
  if (adapter && !adapter.id(input)) throw new Error(`Invalid ${adapter.name} media URL.`);
  const execute = async (page = {}) => {
    // An unadapted URL may redirect onto a policy-controlled site. Never let
    // that route turn a denied site into generic DOM resolution.
    if (!adapter && page.snapshot?.url && findAdapter(page.snapshot.url)) throw new Error('Page redirected to a supported site; use its canonical URL and adapter.');
    const resolved = adapter ? await adapter.resolve(input, page) : { pageUrl: input, items: await page.domMedia() };
    if (adapter?.policy) await adapter.policy(resolved); // Mandatory; exceptions propagate. NO fallback.
    const items = resolved.items.map(item => ({ ...item, ...selectBestVariant(item) }));
    if (!items.length) throw new Error('Page has no supported downloadable media.');
    const result = { ...resolved, items, adapter: adapter?.name || null, site: adapter?.site || 'Generic', ...(!adapter && { warning: 'no site adapter; may be incomplete' }) };
    return operation === 'download' ? saveMedia(result, options, page) : result;
  };
  return adapter && !adapter.needsPage ? execute() : (context.withPage || withPage)(adapter?.pageUrl?.(input) || input, execute);
}
