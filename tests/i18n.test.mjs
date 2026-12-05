import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { extractMessages, parseHtml, walk, stripMarkers } from '../scripts/i18n.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('all English source copy and accessible metadata is explicitly marked or opaque', () => {
  let count = 0;
  for (const file of ['index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html']) {
    const html = readFileSync(`${root}/${file}`, 'utf8');
    count += extractMessages(html).length;
    function check(node, covered = false) {
      covered ||= ['script', 'style', 'svg', 'code', 'kbd'].includes(node.tag) || ['data-t', 'data-en', 'data-opaque', 'data-t-letters'].some((a) => Object.hasOwn(node.attrs, a));
      if (!covered) {
        let cursor = node.innerStart;
        for (const child of node.children) {
          assert.doesNotMatch(html.slice(cursor, child.start).replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, ''), /[A-Za-z]/, `${file}: unmarked copy in ${node.tag}`);
          cursor = child.end;
        }
        assert.doesNotMatch(html.slice(cursor, node.innerEnd).replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, ''), /[A-Za-z]/, `${file}: unmarked copy in ${node.tag}`);
      }
      for (const attr of ['aria-label', 'placeholder', 'alt']) if (node.attrs[attr]) assert.ok((node.attrs['data-t-attr'] || '').split(' ').includes(attr), `${file}: unmarked ${attr}`);
      for (const child of node.children) check(child, covered);
    }
    check(parseHtml(html));
    assert.doesNotMatch(stripMarkers(html), /data-t|data-en|data-opaque/);
  }
  assert.ok(count > 300, `expected complete source extraction, got ${count}`);
});

test('translation validation refuses overlapping units, moved token ancestry and duplicate JSON keys', async () => {
  const { parseCatalog, validateCatalog } = await import('../scripts/i18n.mjs');
  assert.throws(() => extractMessages('<p data-t>Text <span data-t>nested</span></p>'), /nested|overlap/i);
  const source = '{1}Read {2}this{/2}{/1}';
  assert.throws(() => validateCatalog([source], { [source]: '{2}ceci{/2}{1}Lire{/1}' }), /parent|ancestry/i);
  assert.throws(() => parseCatalog('{"key":"a","key":"b"}'), /duplicate/i);
  assert.deepEqual(parseCatalog('{"key":"a: \\\"b\\\": c"}'), { key: 'a: "b": c' });
  assert.equal(stripMarkers('<p data-theme="dark" data-t>Text</p>'), '<p data-theme="dark">Text</p>');
});

test('English islands inside translated messages preserve language and balanced markup', async () => {
  const { translateHtml } = await import('../scripts/i18n.mjs');
  const html = '<p data-t>Text <span data-en>Hello</span></p><p data-en>World</p>';
  assert.equal(translateHtml(html, { 'Text {1}': 'Texte {1}' }),
    '<p>Texte <span lang="en">Hello</span></p><p lang="en">World</p>');
});

test('contributors can extract exact message keys/context and validate all sixteen catalogs without building', () => {
  const run = (command) => spawnSync(process.execPath, ['scripts/i18n-cli.mjs', command], { cwd: root, encoding: 'utf8' });
  const extracted = run('extract');
  assert.equal(extracted.status, 0, extracted.stderr);
  const template = JSON.parse(extracted.stdout);
  assert.equal(Object.keys(template).length, 367);
  assert.ok(Object.values(template).every((v) => v === ''));
  const context = run('context');
  assert.equal(context.status,0,context.stderr);
  assert.deepEqual(JSON.parse(context.stdout).map((x)=>x.source).sort(),Object.keys(template).sort());
  const status = run('status');
  assert.equal(status.status,0,status.stderr);
  assert.match(status.stdout,/16 catalogs.*367 messages/);
  assert.notEqual(run('unknown').status,0);
});

test('French renders all five complete static pages with equivalent language navigation and metadata', async () => {
  const { renderSite } = await import('../scripts/site-build.mjs');
  const built = await renderSite({ root, flag: '' });
  for (const page of ['index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html']) {
    const html = built[`fr/${page}`];
    assert.equal(typeof html, 'string', `missing French ${page}`);
    assert.match(html, /<html lang="fr"/);
    assert.ok(html.includes(`<link rel="canonical" href="https://voxloom.app/fr/${page}">`));
    assert.match(html, /<details[^>]+id="languages"/);
    assert.match(html, /<summary aria-label="Langues: Français"/);
    assert.doesNotMatch(html, /data-t|data-en|data-opaque/);
    assert.doesNotMatch(html, /Hold Control \+ Shift \+ Space and talk|Voxloom transcribes on your Mac\. You choose/);
  }
});

test('English templates extract whole inline messages, protect technical values and render escaped French', async () => {
  const { extractMessages, translateHtml, validateCatalog } = await import('../scripts/i18n.mjs');
  const html = '<p data-t>Hold <kbd>Control</kbd> and <b>talk</b>. Voxloom v0.6.0.</p>';
  const messages = extractMessages(html);
  assert.deepEqual(messages, ['Hold {1} and {2}talk{/2}. {3} {4}.']);
  const catalog = { [messages[0]]: 'Maintenez {1} et {2}parlez{/2}. {3} {4}. <script>&"' };
  validateCatalog(messages, catalog);
  const result = translateHtml(html, catalog);
  assert.ok(result.includes('<kbd>Control</kbd>'));
  assert.ok(result.includes('<b>parlez</b>'));
  assert.ok(result.includes('Voxloom v0.6.0'));
  assert.ok(result.includes('&lt;script&gt;&amp;&quot;'));
  assert.doesNotMatch(result, /data-t|<script>/);
  assert.throws(() => validateCatalog(messages, {}), /missing/i);
  assert.throws(() => validateCatalog(messages, { [messages[0]]: 'perdu' }), /placeholder/i);
  assert.throws(() => validateCatalog(messages, { ...catalog, unused: 'inutile' }), /unused/i);
});
