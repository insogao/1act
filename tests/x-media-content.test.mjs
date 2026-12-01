import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const common = fs.readFileSync(new URL('../extension/media/button-content.js', import.meta.url), 'utf8');
const source = fs.readFileSync(new URL('../extension/x-media-content.js', import.meta.url), 'utf8');
test('photo and GIF buttons survive action-bar replacement and recycled posts without duplicates', () => {
  for (const media of ['tweetPhoto', 'videoPlayer']) {
    let observer, href = '/NASA/status/123456789', bar;
    const sent = [];
    function element() {
      const attrs = new Map();
      return { style: {}, children: [], setAttribute(k, v) { attrs.set(k, v); }, getAttribute(k) { return attrs.get(k); }, querySelector(s) { return s === 'span' ? {} : this.children.find(x => x.getAttribute('data-oneact-xmedia')); }, addEventListener(k, fn) { this[k] = fn; }, appendChild(b) { this.children.push(b); }, remove() { bar.children = bar.children.filter(x => x !== this); } };
    }
    bar = element();
    const attrs = new Map();
    const article = {
      hasAttribute(k) { return attrs.has(k); }, setAttribute(k, v) { attrs.set(k, v); },
      querySelector(s) {
        if (s.includes(' time')) return { closest: () => ({ getAttribute: () => href }) };
        if (s === '[role="group"]') return bar;
        if (s.includes('videoPlayer')) return s.includes(media) ? {} : null;
        return bar.querySelector(s);
      },
    };
    const context = { window: {}, location: { origin: 'https://x.com' }, URL, document: { querySelectorAll: () => [article], createElement: element, documentElement: {} }, MutationObserver: class { constructor(fn) { observer = fn; } observe() {} }, setTimeout: fn => fn(), chrome: { runtime: { sendMessage: message => sent.push(message) } } };
    vm.createContext(context);
    vm.runInContext(common, context);
    vm.runInContext(source, context);
    assert.equal(bar.children.length, 1, media);
    observer();
    assert.equal(bar.children.length, 1);
    bar = element();
    observer();
    assert.equal(bar.children.length, 1, 'replaced action bar needs a fresh button');
    href = '/SpaceX/status/987654321';
    observer();
    assert.equal(bar.children.length, 1, 'recycled article must not duplicate');
    bar.children[0].click({ preventDefault() {}, stopPropagation() {} });
    assert.equal(sent[0].url, 'https://x.com/SpaceX/status/987654321');
  }
});
