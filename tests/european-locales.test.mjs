import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decode, locales, parseHtml, walk } from '../scripts/i18n.mjs';
import { renderSite } from '../scripts/site-build.mjs';
import { initialDestination, resolveLanguage } from '../language-preference.js';

// VOXL-011 acceptance is independent of the production registry.
const additions = [
  ['ru', 'Русский', 'Cyrl', 'RU'],
  ['uk', 'Українська', 'Cyrl', 'UA'],
  ['pl', 'Polski', 'Latn', 'PL'],
  ['nl', 'Nederlands', 'Latn', 'NL'],
];

test('Ukrainian homepage hero explicitly promises local dictation on Mac', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const built = await renderSite({ root, flag: process.env.VOXLOOM_ANALYTICS });
  const html = built['uk/index.html'];
  let hero;
  walk(parseHtml(html), node => {
    if (node.tag === 'header' && node.attrs.class === 'sleeve-copy') hero = node;
  });
  assert.ok(hero, 'missing homepage hero');
  let edition;
  walk(hero, node => {
    if (node.tag === 'p' && node.attrs.class === 'edition') edition = node;
  });
  assert.ok(edition, 'missing hero edition copy');
  const copy = decode(html.slice(edition.innerStart, edition.innerEnd).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
  assert.match(copy, /^Локальне диктування на Mac ·/, 'hero must retain the explicit on-device claim');
});

test('Russian, Ukrainian, Polish and Dutch are distinct LTR website choices', () => {
  for (const [tag, name] of additions) {
    assert.deepEqual(locales.find(locale => locale.tag === tag), {tag, prefix: tag, name, dir: 'ltr'});
  }
});

test('European browser tags resolve by language and reject unsupported explicit scripts', () => {
  for (const [tag, , script, region] of additions) {
    for (const candidate of [tag, `${tag}-${region}`, `${tag}-${script}-${region}`, `${tag.toUpperCase()}-${region}`, `${tag}-${region}-u-nu-latn`]) {
      assert.equal(resolveLanguage(candidate), tag, candidate);
    }
    for (const wrong of ['Arab', script === 'Cyrl' ? 'Latn' : 'Cyrl']) {
      assert.equal(resolveLanguage(`${tag}-${wrong}-${region}`), null, `${tag}-${wrong}`);
    }
  }
  assert.equal(resolveLanguage('nl-BE'), 'nl');
  assert.equal(resolveLanguage('uk-CA'), 'uk');
  assert.equal(resolveLanguage('ru-UA'), 'ru');
  assert.equal(resolveLanguage('be-BY'), null, 'Belarusian is deferred, not Russian');
});

test('European manual preferences win; explicit URLs and English intent stay authoritative', () => {
  const target = (path, saved, languages) => initialDestination(new URL(path, 'https://voxloom.app'), saved, languages);
  for (const [tag, , , region] of additions) {
    assert.equal(target('/?campaign=one#main', tag, ['fr-FR']), `/${tag}/index.html?campaign=one#main`);
    assert.equal(target('/', null, [`${tag}-${region}`]), `/${tag}/index.html`);
    assert.equal(target('/', 'en', [`${tag}-${region}`]), null);
    assert.equal(target('/?lang=en', tag, ['fr-FR']), null);
    for (const file of ['index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html']) {
      assert.equal(target(`/${tag}/${file}`, 'fr', ['de-DE']), null);
    }
  }
  assert.equal(target('/', null, ['ru-Latn', 'uk-Latn', 'pl-Cyrl', 'nl-Arab', 'uk-UA']), '/uk/index.html');
  assert.equal(target('/', 'nl-BE', ['pl-PL']), '/pl/index.html', 'stored manual choices must be exact catalog tags');
});
