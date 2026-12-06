import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { renderSite, buildSite, files, pages, analyticsSnippet, messagesFor, assertSourceReady } from '../scripts/site-build.mjs';
import { parseHtml, walk, decode, extractMessages, validateCatalog, stripMarkers } from '../scripts/i18n.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://voxloom.app';
// Independent acceptance registry: accidental additions/removals must fail.
const choices = [['en',''],['fr','fr'],['es','es'],['de','de'],['it','it'],['pt-BR','pt-br'],['ja','ja'],['ko','ko'],['zh-Hans','zh-hans'],['zh-Hant','zh-hant'],['hi','hi'],['ar','ar'],['bn','bn'],['id','id'],['ur','ur'],['pa-Guru','pa-guru'],['pa-Arab','pa-arab'],['ru','ru'],['uk','uk'],['pl','pl'],['nl','nl']];
const pathFor = (prefix, page) => prefix ? `/${prefix}/${page}` : page === 'index.html' ? '/' : `/${page}`;
const htmlFiles = choices.flatMap(([, prefix]) => pages.map((p) => prefix ? `${prefix}/${p}` : p));
const source = await assertSourceReady(root);
const required = messagesFor(source);
const allModes = await Promise.all([undefined, '1'].map((flag) => renderSite({ root, flag })));
const nodes = (html) => { const found = []; walk(parseHtml(html), (n) => found.push(n)); return found; };
const values = (html, tag) => nodes(html).filter((n) => n.tag === tag).map((n) => html.slice(n.start, n.end)).sort();
const ids = (html) => nodes(html).filter((n) => n.attrs.id).map((n) => n.attrs.id).sort();
const external = (html) => nodes(html).filter((n) => n.tag === 'a' && /^https?:/.test(n.attrs.href || '')).map((n) => n.attrs.href).sort();
const mainTags = (html) => {
  const main = nodes(html).find((n) => n.tag === 'main');
  return nodes(html.slice(main.start, main.end)).filter((n) => !['span','i','bdi'].includes(n.tag)).map((n) => n.tag).sort();
};

for (const [mode, built] of allModes.entries()) {
  const enabled = mode === 1;
  for (const [tag, prefix] of choices) for (const page of pages) {
    const file = prefix ? `${prefix}/${page}` : page;
    test(`${enabled ? 'enabled' : 'disabled'} ${tag}/${page}: complete static metadata, links, parity and download contract`, () => {
      const html = built[file], english = built[page];
      assert.equal(typeof html, 'string');
      const all = nodes(html);
      assert.equal(all.find((n) => n.tag === 'html').attrs.lang, tag);
      const url = origin + pathFor(prefix, page);
      assert.deepEqual(all.filter((n) => n.attrs.rel === 'canonical').map((n) => n.attrs.href), [url]);
      assert.deepEqual(all.filter((n) => n.attrs.property === 'og:url').map((n) => n.attrs.content), [url]);
      const alternates = all.filter((n) => n.attrs.rel === 'alternate');
      if (page === 'get-mac.html') {
        assert.equal(alternates.length, 0);
        assert.ok(all.some((n) => n.tag === 'meta' && n.attrs.name === 'robots' && n.attrs.content === 'noindex'));
      } else {
        assert.equal(alternates.length, 22);
        const expected = [...choices.map(([language, pre]) => [language, origin + pathFor(pre, page)]), ['x-default', origin + pathFor('', page)]];
        assert.deepEqual(alternates.map((n) => [n.attrs.hreflang, n.attrs.href]), expected);
        for (const [, pre] of choices) assert.deepEqual(nodes(built[pre ? `${pre}/${page}` : page]).filter((n) => n.attrs.rel === 'alternate').map((n) => [n.attrs.hreflang,n.attrs.href]), expected);
      }
      for (const meta of ['description','og:title','og:description','twitter:title','twitter:description']) {
        const content = all.find((n) => (n.attrs.name || n.attrs.property) === meta)?.attrs.content;
        assert.ok(content?.trim(), `missing ${meta}`);
        // "Privacy" is valid Italian and Dutch as well as English. Assert the
        // precise shared title instead of requiring an artificial synonym.
        const sharedPrivacyTitle = ['it','nl'].includes(tag) && page === 'privacy.html' && ['og:title','twitter:title'].includes(meta);
        if (sharedPrivacyTitle) assert.equal(content, 'Privacy — Voxloom');
        else if (tag !== 'en') assert.notEqual(content, nodes(english).find((n) => (n.attrs.name || n.attrs.property) === meta)?.attrs.content, `untranslated ${meta}`);
      }
      assert.ok(all.find((n) => n.attrs.property === 'og:image:alt').attrs.content.includes('Your voice. Any app. Zero cloud.'));
      assert.doesNotMatch(html, /data-t(?:[- =])|data-en|data-opaque|voxloom-analytics-card|\{\/?\d+\}/);
      assert.deepEqual(ids(html), ids(english));
      assert.equal(new Set(ids(html)).size, ids(html).length, 'duplicate IDs');
      assert.deepEqual(mainTags(html), mainTags(english), 'main structural elements changed');
      for (const protectedTag of ['code','kbd','noscript','script']) assert.deepEqual(values(html,protectedTag).map(s=>s.replace(/ lang="en" dir="ltr"/g,'')), values(english,protectedTag), `${protectedTag} modified beyond English/direction annotation`);
      assert.deepEqual(external(html), external(english), 'external destination changed');
      assert.deepEqual([...html.matchAll(/v\d+\.\d+\.\d+/g)].map(([v])=>v).sort(), [...english.matchAll(/v\d+\.\d+\.\d+/g)].map(([v])=>v).sort(), 'version changed');
      const languageNav = all.find((n) => n.attrs.id === 'languages');
      assert.equal(languageNav.tag, 'details');
      assert.ok(!Object.hasOwn(languageNav.attrs, 'open'));
      const summary = nodes(html.slice(languageNav.start,languageNav.end)).find((n) => n.tag === 'summary');
      assert.ok(summary.attrs['aria-label']);
      const languageLinks = nodes(html.slice(languageNav.start,languageNav.end)).filter((n) => n.tag === 'a');
      assert.equal(languageLinks.length, 21);
      assert.deepEqual(languageLinks.map((n)=>[n.attrs.lang,n.attrs.hreflang,n.attrs.href]),choices.map(([language,pre])=>[language,language,pathFor(pre,page === 'get-mac.html' ? 'download.html' : page)+(language === 'en' ? '?lang=en' : '')]));
      assert.equal(languageLinks.filter((n) => n.attrs['aria-current']).length,1);
      assert.equal(languageLinks.find((n) => n.attrs['aria-current']).attrs.lang, tag);
      assert.equal(all.filter((n) => n.attrs.class === 'language-check').length, 1);
      const header = all.find((n) => n.tag === 'nav' && n.attrs.class?.includes('nav'));
      assert.doesNotMatch(html.slice(header.start, header.end), /language|hreflang|◎|globe/i);
      assert.deepEqual(all.filter((n) => n.tag === 'script' && n.attrs.src && !n.attrs.src.startsWith('/_vercel/')).map((n) => [n.attrs.type,n.attrs.src]), [['module','/language-preference.js']]);
      for (const n of all) {
        for (const attr of ['href','src']) {
          const ref = n.attrs[attr]; if (!ref) continue;
          const link = new URL(decode(ref), url);
          if (link.origin !== origin || link.pathname.startsWith('/_vercel/')) continue;
          const target = link.pathname === '/' ? 'index.html' : link.pathname.slice(1);
          assert.ok(Object.hasOwn(built,target) || files.includes(target), `missing ${ref}`);
          if (link.hash) assert.ok(nodes(built[target]).some((x) => x.attrs.id === decodeURIComponent(link.hash.slice(1))), `missing fragment ${ref}`);
          if (tag !== 'en' && n.tag === 'a' && target.endsWith('.html')) {
            const pickerLink = n.start > languageNav.start && n.end < languageNav.end;
            const englishReference = page === 'privacy.html' && n.attrs.href === '/privacy.html' && n.attrs.hreflang === 'en' && n.attrs.lang === undefined && n.attrs.dir === undefined;
            if (!englishReference && !pickerLink) assert.ok(target.startsWith(`${prefix}/`), `lost locale: ${ref}`);
          }
          if (tag !== 'en' && n.tag === 'link' && ['stylesheet','icon','apple-touch-icon','manifest'].includes(n.attrs.rel)) assert.ok(ref.startsWith('/'), `relative shared asset ${ref}`);
        }
        for (const attr of ['aria-labelledby','aria-describedby']) for (const id of (n.attrs[attr] || '').split(' ').filter(Boolean)) assert.ok(ids(html).includes(id), `missing ARIA target ${id}`);
      }
      assert.equal(html.split(analyticsSnippet).length-1, enabled ? 1 : 0);
      assert.equal(html.split('/_vercel/insights/script.js').length-1, enabled ? 1 : 0);
      assert.equal(ids(html).includes('site-analytics-h'), enabled && page === 'privacy.html');
      assert.doesNotMatch(html, /localStorage|sessionStorage|document\.cookie|navigator\.language|fetch\(/);
      if (tag !== 'en') {
        assert.ok(all.some((n) => n.attrs.class === 'locale-note'));
        for (const n of nodes(source[page]).filter((n) => Object.hasOwn(n.attrs,'data-en'))) {
          const original = stripMarkers(source[page].slice(n.innerStart,n.innerEnd));
          assert.ok(all.some((x) => x.attrs.lang === 'en' && html.slice(x.innerStart,x.innerEnd) === original), 'English example lost its language annotation');
        }
        const mail = all.find((n) => n.attrs.href?.startsWith('mailto:'));
        if (mail) {
          const parsed = new URL(decode(mail.attrs.href));
          assert.ok(parsed.searchParams.get('body').endsWith(origin+pathFor(prefix,page === 'index.html' ? page : 'download.html')));
          assert.ok(parsed.searchParams.get('subject'));
        }
        if (page === 'privacy.html') assert.match(html, /\.pm-disk::before\{content:/);
        if (page === 'changelog.html') for (const cls of ['ad','ct','dl']) assert.ok(html.includes(`.dv-lines .${cls}::before{content:`));
      }
      if (page === 'get-mac.html') {
        assert.equal(all.find((n) => n.attrs.id === 'dmg-link').attrs.href, 'https://github.com/voxloom-app/voxloom/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg');
        assert.ok(!all.some((n) => n.tag === 'a' && /(?:^|\/)get-mac\.html/.test(n.attrs.href || '')));
      }
    });
  }
  test(`${enabled ? 'enabled' : 'disabled'} build has exactly 105 pages, an 84-URL sitemap, robots and an exact 122-file allowlist`, () => {
    assert.deepEqual(Object.keys(built).sort(), [...htmlFiles,'sitemap.xml','robots.txt'].sort());
    const locs = [...built['sitemap.xml'].matchAll(/<loc>(.*?)<\/loc>/g)].map(([,url])=>url);
    assert.equal(locs.length,84); assert.equal(new Set(locs).size,84);
    assert.deepEqual(locs.sort(),choices.flatMap(([,pre])=>pages.filter((p)=>p!=='get-mac.html').map((p)=>origin+pathFor(pre,p))).sort());
    assert.doesNotMatch(built['sitemap.xml']+built['robots.txt'], /get-mac/);
    assert.match(built['robots.txt'], /Sitemap: https:\/\/voxloom.app\/sitemap.xml/);
  });
}

for (const [tag] of choices.slice(1)) test(`${tag} catalog covers every source message without English paragraph fallback`, () => {
  const catalog = JSON.parse(readFileSync(resolve(root,'i18n',`${tag}.json`),'utf8'));
  validateCatalog(required,catalog);
  assert.equal(Object.keys(catalog).length,required.length);
  for (const [source,value] of Object.entries(catalog)) {
    const prose = source.replace(/\{\/?\d+\}/g,'').trim();
    if (prose.split(/\s+/).length >= 4) assert.notEqual(value,source,`English fallback: ${source}`);
  }
  const text = Object.values(catalog).join(' ');
  const scripts = {hi:/\p{Script=Devanagari}/u, ar:/\p{Script=Arabic}/u, bn:/\p{Script=Bengali}/u, ur:/\p{Script=Arabic}/u, 'pa-Guru':/\p{Script=Gurmukhi}/u, 'pa-Arab':/\p{Script=Arabic}/u, ru:/\p{Script=Cyrillic}/u, uk:/\p{Script=Cyrillic}/u};
  if (scripts[tag]) {
    assert.match(text,scripts[tag]);
    for (const [key,value] of Object.entries(catalog)) if (key.replace(/\{\/?\d+\}/g,'').trim().length > 25) assert.match(value,scripts[tag],key);
  }
  if (tag === 'id') assert.doesNotMatch(text,/[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}]/u);
  if (tag === 'ja') assert.match(text, /[\u3040-\u30ff]/);
  if (tag === 'ko') assert.match(text, /[\uac00-\ud7af]/);
  if (tag === 'zh-Hans') { assert.match(text,/隐私/); assert.doesNotMatch(text, /隱私|下載|儲存|設定/); }
  if (tag === 'zh-Hant') { assert.match(text,/隱私/); assert.doesNotMatch(text, /隐私|下载|设置|录音/); }
  if (['fr','es','de','it','pt-BR','pl','nl'].includes(tag)) assert.doesNotMatch(text, /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/);
});

test('invalid/incomplete catalogs fail before deleting existing output in either analytics mode', async () => {
  const fixture = mkdtempSync(join(tmpdir(),'voxloom-invalid-catalog-'));
  const out = mkdtempSync(join(tmpdir(),'voxloom-retained-output-'));
  try {
    for (const file of files) cpSync(resolve(root,file),resolve(fixture,file),{recursive:true});
    cpSync(resolve(root,'i18n'),resolve(fixture,'i18n'),{recursive:true});
    const original = readFileSync(resolve(fixture,'i18n/fr.json'),'utf8');
    for (const flag of ['', '1']) for (const mutation of [()=>'not json', ()=>'{}', () => JSON.stringify({ ...JSON.parse(original), unused:'inutilisé' }), () => JSON.stringify({ ...JSON.parse(original), [required[0]]:'missing tokens' })]) {
      writeFileSync(resolve(out,'SENTINEL'),'keep');
      writeFileSync(resolve(fixture,'i18n/fr.json'),mutation());
      await assert.rejects(()=>buildSite({root:fixture,output:out,flag}));
      assert.deepEqual(readdirSync(out),['SENTINEL']);
      assert.equal(readFileSync(resolve(out,'SENTINEL'),'utf8'),'keep');
    }
  } finally { rmSync(fixture,{recursive:true,force:true}); rmSync(out,{recursive:true,force:true}); }
});
