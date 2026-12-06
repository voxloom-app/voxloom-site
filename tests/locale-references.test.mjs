import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { decode, extractMessages, locales, parseHtml, walk } from '../scripts/i18n.mjs';
import { renderSite } from '../scripts/site-build.mjs';

// Rendered product references across catalogs and literal app/settings labels
// in the Russian, Ukrainian, Polish and Dutch pages. Rendered in memory only.
const root = fileURLToPath(new URL('../', import.meta.url));
const built = await renderSite({ root, flag: '' });
const reviewed = ['ru', 'uk', 'pl', 'nl'];
const file = (tag, page) => [locales.find(locale => locale.tag === tag).prefix, page].filter(Boolean).join('/');
const nodes = (html) => { const found = []; walk(parseHtml(html), (n) => found.push(n)); return found; };
const markup = (html, n) => html.slice(n.start, n.end);
const text = (html, n) => decode(html.slice(n.innerStart, n.innerEnd).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
// Visible text of the single element matching `predicate`; a second match is a locator failure.
function only(name, predicate, label) {
  const html = built[name];
  assert.equal(typeof html, 'string', `missing ${name}`);
  const matches = nodes(html).filter((n) => predicate(n, html));
  assert.equal(matches.length, 1, `${name}: expected one ${label}, found ${matches.length}`);
  return text(html, matches[0]);
}
const homeTag = (tag) => only(file(tag, 'index.html'), (n, html) => n.attrs.class === 'll-tag' && text(html, n).includes('TypeScript'), 'dictionary illustration tag');
const privacyFiles = (tag) => only(file(tag, 'privacy.html'), (n, html) => n.tag === 'li' && n.children[0]?.tag === 'b' && n.children.some(child => child.tag === 'code' && text(html, child) === 'dictionary.json'), 'local files item');
const changelogItem = (tag, pull, anchor = '') => only(file(tag, 'changelog.html'), (n, html) => n.tag === 'li' && markup(html, n).includes(`/pull/${pull}"`) && text(html, n).includes(anchor), `#${pull} item`);

test('Microsoft Word stays protected while Voxloom’s Word dictionary is translatable copy', () => {
  assert.deepEqual(extractMessages('<p data-t>Your Word dictionary pastes into Word.</p>'), ['Your Word dictionary pastes into {1}.']);
  const keys = ['index.html', 'privacy.html', 'changelog.html'].flatMap((page) => extractMessages(readFileSync(`${root}/${page}`, 'utf8')));
  for (const key of [
    'Word dictionary · kept as {1}',
    '{1}Word dictionary{/1}: {2}. {3}{4}{/3}: {5}. Both are stored locally and are not encrypted.',
    '{1}Smarter dictionary:{/1} your Word dictionary now steers transcription. Terms are passed to {2} as hints and fixed in context during cleanup ({3}#{4}{/3}, {5}#{6}{/5}).',
  ]) assert.ok(keys.includes(key), key);
  assert.deepEqual(keys.filter((key) => /\bWord\b(?! dictionary)/.test(key)), [], 'the Word product name must remain a placeholder');
});

test('ru, uk, pl and nl call the word dictionary a dictionary, not Microsoft Word, on home, privacy and changelog', () => {
  const expected = {
    ru: ['Словарь слов · написание TypeScript сохранено', 'Словарь слов', 'ваш словарь слов теперь направляет распознавание речи'],
    uk: ['Словник слів · збережено написання TypeScript', 'Словник слів', 'ваш словник слів тепер спрямовує розпізнавання мовлення'],
    pl: ['Słownik słów · zachowano zapis TypeScript', 'Słownik słów', 'Twój słownik słów wpływa teraz na rozpoznawanie mowy'],
    nl: ['Woordenboek · behouden als TypeScript', 'Woordenboek', 'je woordenboek stuurt nu de transcriptie'],
  };
  for (const tag of reviewed) {
    const [home, privacy, changelog] = expected[tag];
    assert.equal(homeTag(tag), home, `${tag} home`);
    const files = privacyFiles(tag);
    assert.ok(files.startsWith(`${privacy}: dictionary.json. Settings: settings.json.`), `${tag} privacy: ${files}`);
    const smarter = changelogItem(tag, 155);
    assert.ok(smarter.includes(changelog), `${tag} changelog: ${smarter}`);
    for (const copy of [home, files, smarter]) assert.doesNotMatch(copy, /\bWord\b/, `${tag}: ${copy}`);
  }
  assert.equal(homeTag('en'), 'Word dictionary · kept as TypeScript');
});

test('no translated catalog attributes the app’s dictionary to Microsoft Word', () => {
  for (const {tag} of locales.slice(1)) {
    for (const copy of [homeTag(tag), privacyFiles(tag), changelogItem(tag, 155)]) {
      assert.doesNotMatch(copy, /\bWord\b/, `${tag}: ${copy}`);
    }
  }
});

test('the four new privacy pages identify the desktop retention setting and choices', () => {
  for (const tag of reviewed) {
    const copy = only(file(tag, 'privacy.html'), (n, html) => n.tag === 'li' && n.children.some(
      child => child.tag === 'b' && text(html, child) === 'Transcript retention'
    ), 'desktop retention setting');
    for (const choice of [/\bOff\b/, /\b30\b/, /\bUntil deleted\b/]) assert.match(copy, choice, tag);
  }
});

test('the v0.6.0 changelog limits its password-field claim to fields macOS identifies', () => {
  for (const {tag} of locales) {
    const html = built[file(tag, 'changelog.html')];
    const items = (version) => {
      const panel = nodes(html).find(n => n.attrs.class === `dv-panel p${version}`);
      return panel.children.find(n => n.tag === 'ul').children.map(n => text(html, n));
    };
    const qualified = items('050').find(line => line.includes('macOS'));
    assert.ok(qualified && items('060').includes(qualified), `${tag}: use the OS-qualified summary`);
    const note = nodes(html).find(n => n.tag === 'li' && markup(html, n).includes('/pull/209"') && text(html, n).includes('Home') && text(html, n).includes('Failed'));
    assert.ok(note && text(html, note).includes('macOS'), `${tag}: missing qualified release note`);
    const heading = text(html, note.children[0]).replace(/[\s:：]+$/u, '');
    const privacy = built[file(tag, 'privacy.html')];
    assert.ok(nodes(privacy).some(n => n.tag === 'dt' && text(privacy, n) === heading), `${tag}: use the neutral privacy topic, not a blanket guarantee`);
  }
});

test('Microsoft Word references keep the literal product name in all locales', () => {
  for (const {tag} of locales) {
    const name = file(tag, 'changelog.html');
    const pitch = only(name, (n) => n.attrs.class === 'lg-pitch', 'latest release pitch');
    const html = built[name];
    const latest = nodes(html).find((n) => n.tag === 'section' && n.attrs['aria-labelledby'] === 'v060-h');
    const summaries = nodes(markup(html, latest)).filter((n) => n.attrs.class === 'rel-sum');
    assert.equal(summaries.length, 1, `${tag} v0.6.0 summary`);
    const paste = changelogItem(tag, 209, 'Clipboard fallback');
    for (const copy of [pitch, text(markup(html, latest), summaries[0]), paste]) assert.match(copy, /\bWord\b/, `${tag}: ${copy}`);
  }
});

test('download permission steps use each locale’s actual macOS settings names', () => {
  const paths = {
    ru: ['Системные настройки (System Settings) → Конфиденциальность и безопасность → Микрофон', 'Системные настройки (System Settings) → Конфиденциальность и безопасность → Универсальный доступ'],
    uk: ['Системні параметри (System Settings) → Приватність і безпека → Мікрофон', 'Системні параметри (System Settings) → Приватність і безпека → Доступність'],
    pl: ['Ustawienia systemowe (System Settings) → Prywatność i ochrona → Mikrofon', 'Ustawienia systemowe (System Settings) → Prywatność i ochrona → Dostępność'],
    nl: ['Systeeminstellingen (System Settings) → Privacy en beveiliging → Microfoon', 'Systeeminstellingen (System Settings) → Privacy en beveiliging → Toegankelijkheid'],
  };
  for (const tag of reviewed) {
    const html = built[file(tag, 'download.html')];
    assert.deepEqual(nodes(html).filter((n) => n.tag === 'b' && text(html, n).includes('→')).map((n) => text(html, n)), paths[tag], tag);
  }
  // The current Ukrainian pane uses «Контроль вводу»; older Apple guides use «Контроль входу».
  const pages = (tag) => ['download.html', 'changelog.html'].map((page) => built[file(tag, page)]).join('\n');
  assert.match(built['uk/download.html'], /«Контроль вводу» \(Input Monitoring\)/);
  assert.doesNotMatch(pages('uk'), /Моніторинг вводу|Конфіденційність і безпека/);
  assert.equal(pages('nl').split('‘Invoer vastleggen’').length - 1, 3);
  assert.doesNotMatch(pages('nl'), /Invoercontrole/);
});

test('the historical Third-Party Notices path stays a literal app path', () => {
  for (const tag of ['en', ...reviewed]) {
    const name = file(tag, 'changelog.html');
    const label = only(name, (n, html) => n.tag === 'b' && text(html, n).includes('Third-Party Notices'), 'notices path');
    assert.equal(label, 'Settings → Privacy → Licenses → Third-Party Notices', tag);
    assert.ok(changelogItem(tag, 195, label), tag);
  }
});
