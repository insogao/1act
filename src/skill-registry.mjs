import { UserSkills } from './user-skills.mjs';
import { listSites } from '../extension/media/registry.js';

// Independent design informed by AnyUse's MIT meta_tools.py (fixed discovery /
// describe / dispatch surface) and Browsentic's Apache-2.0 tool-registry.ts
// (separate executable code from discovery metadata). No source copied.
const policy = 'One explicitly user-requested public item/post at a time. No bulk crawl, DRM, watermark removal or access-control bypass. X uses public embed data only. TikTok downloadSetting must be 0 (both item and author when present); only the provided watermarked downloadAddr is allowed. Adapter errors/denials never fall back. DOM fallback is only for sites with no adapter and may be incomplete.';
const kinds = ['video', 'photo', 'animated_gif'];
const definitions = [
  { name: 'media.resolve', summary: 'Resolve one media URL through its site adapter or labelled DOM fallback.', method: 'mediaResolve' },
  { name: 'media.download', summary: 'Save one requested post/item through Chrome Downloads.', method: 'mediaDownload' },
  { name: 'media.sites', summary: 'List bundled media site adapters.', method: null },
];
const url = { type: 'string', description: 'One full public post/video/page URL; X also accepts a bare post ID.' };
const schemas = {
  'media.resolve': { type: 'object', properties: { url }, required: ['url'], additionalProperties: false },
  'media.download': { type: 'object', properties: { url, kinds: { type: 'array', items: { type: 'string', enum: kinds } }, subdir: { type: 'string', description: 'Relative directory under Downloads, default 1Act/<site>.' } }, required: ['url'], additionalProperties: false },
  'media.sites': { type: 'object', properties: {}, additionalProperties: false },
};
export function createSkillRegistry(call, options = {}) {
  const users = options.users || new UserSkills({ ...options, call });
  const lookup = name => {
    const definition = definitions.find(skill => skill.name === name);
    if (!definition) throw new Error(`Unknown skill: ${name}`);
    return definition;
  };
  return Object.freeze({
    list() {
      return definitions.map(({ name, summary }) => ({ name, summary, sites: ['x.com', 'twitter.com', 'tiktok.com'], source: 'builtin', status: 'ready', kinds: [...kinds] })).concat(users.list());
    },
    describe(name) {
      if (!definitions.some(d => d.name === name)) return users.describe(name);
      const { summary } = lookup(name);
      return structuredClone({ name, summary, params: schemas[name], returns: name === 'media.sites' ? '[{name, sites, kinds}]' : `{adapter: string|null, site, warning?, id?, user?, permission?, ${name.endsWith('download') ? 'files: [{kind, filename, state, path, downloadId, ...}]' : 'items: [{kind, variants: [{url, bitrate?, width?, height?, mime?}], url, filename, needsPageContext?, fromQuote?, sourcePostId?, ...}]'}}`, policy, example: name === 'media.sites' ? 'await cua.skills.run("media.sites", {});' : `await cua.skills.run(${JSON.stringify(name)}, { url: "https://x.com/NASA/status/2125641758432284978" });` });
    },
    async run(name, args = {}, options = {}) {
      if (!definitions.some(d => d.name === name)) return users.run(name, args, options);
      const definition = lookup(name);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Skill args must be an object.');
      const schema = schemas[name];
      for (const key of Object.keys(args)) if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown parameter: ${key}`);
      if (definition.method && (typeof args.url !== 'string' || !args.url.trim())) throw new Error('Expected one url string.');
      if (args.kinds !== undefined && (!Array.isArray(args.kinds) || !args.kinds.length || args.kinds.some(kind => !kinds.includes(kind)))) throw new Error('Invalid media kinds.');
      if (args.subdir !== undefined && typeof args.subdir !== 'string') throw new Error('Expected subdir string.');
      if (!definition.method) return listSites();
      return call(definition.method, { ...args });
    },
  });
}

export const SKILL_META_TOOLS = [
  { name: 'skills_list', description: 'List compact built-in and user skill metadata; use skills_describe for details.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'skills_describe', description: 'Describe one skill: parameters, result, mandatory policy, limits and example.', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false } },
  { name: 'skills_run', description: 'Run one described skill through the same mandatory policy gates as cua.skills.run.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, args: { type: 'object' }, version: { type: 'string', description: 'Published user skill version, bypassing a dev link.' } }, required: ['name'], additionalProperties: false } },
];
