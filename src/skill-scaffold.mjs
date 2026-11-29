import fs from 'node:fs';
import path from 'node:path';

export function scaffoldSkill(site, root = process.cwd()) {
  if (!/^[a-z][a-z0-9-]{0,49}$/.test(site || '')) throw new Error('Expected --site with a lowercase site name (letters, digits, hyphens).');
  const directory = path.resolve(root, '1act-skills', site);
  const files = [path.join(directory, 'adapter.mjs'), path.join(directory, 'inspect.mjs')];
  if (files.some(file => fs.existsSync(file))) throw new Error('Skill scaffold already exists; no files overwritten.');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(files[0], `// Draft only: not loaded by the extension or daemon in phase 1.\n// To bundle: import into extension/media/registry.js after review and tests.\n// Reuse fetchJson/pageJson/domMedia from extension/media/blocks.js.\n// Match the WHOLE hostname, so malformed URLs cannot escape site policy.\nexport default {\n  name: ${JSON.stringify(site)},\n  match: url => new URL(url).hostname === ${JSON.stringify(site + '.example')},\n  id: url => new URL(url).pathname.split('/').pop(),\n  async resolve(url, page) {\n    // Locate a single requested public item; map JSON into common items.\n    // Never substitute playback URLs when download permission is denied.\n    throw new Error('Implement resolver from inspected page data');\n    // return { items: [{ kind: 'video', variants: [{ url: 'https://...', mime: 'video/mp4' }], filename: 'item.mp4' }] };\n  },\n  policy(result) {\n    // Fail closed on disabled, missing or unknown creator permission.\n    throw new Error('Implement site policy before enabling downloads');\n  },\n};\n`, { flag: 'wx' });
  fs.writeFileSync(files[1], `// Scratch inspection, run in a 1Act JS session after creating your OWN tab:\n// node ./bin/1act.mjs js --file ${JSON.stringify(files[1])}\n// let tab = await cua.createBrowserTab('chrome', 'https://${site}.example/item/id');\n// Inspect JSON script IDs before selecting a path (never execute page strings).\nlet scripts = await tab.evaluate("Array.from(document.querySelectorAll('script[type=\\\"application/json\\\"]')).map(s => ({id:s.id, sample:s.textContent.slice(0,200)}))");\nnodeRepl.write(scripts);\n// let data = await tab.evaluate("JSON.parse(document.querySelector('#YOUR_JSON_ID').textContent)");\n// Assert ID, privacy and creator download permission, then choose a path.\n// Add recorded non-private JSON fixtures and node:test assertions before bundling.\n// await tab.close(); // Close only the tab you created.\n`, { flag: 'wx' });
  return files;
}
