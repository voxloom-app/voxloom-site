import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { translateHtml, extractMessages, letterHtml, parseHtml, walk, decode, locales } from '../scripts/i18n.mjs';
import { renderSite } from '../scripts/site-build.mjs';
import { renderPage } from '../scripts/localized-pages.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));
const nodes = html => { const all=[]; walk(parseHtml(html), n=>all.push(n)); return all; };

test('RTL rendering isolates nested English examples, opaque labels, keys, code and technical tokens, never attributes', () => {
  const html = '<p data-t data-t-attr="aria-label" aria-label="Download Voxloom">Use <span data-en>Hello <b>world</b></span> <kbd>Control</kbd> <code>git status</code> <b data-opaque>Settings</b> Voxloom v0.6.0.</p>';
  const catalog = Object.fromEntries(extractMessages(html).map(key=>[key,`عربي ${key}`]));
  const rendered = translateHtml(html,catalog,{rtl:true});
  assert.match(rendered,/<span lang="en" dir="ltr">Hello <b>world<\/b><\/span>/);
  for (const tag of ['kbd','code','b']) assert.match(rendered,new RegExp(`<${tag} lang="en" dir="ltr">`));
  assert.match(rendered,/<bdi lang="en" dir="ltr">Voxloom<\/bdi> <bdi lang="en" dir="ltr">v0\.6\.0<\/bdi>/);
  assert.equal(nodes(rendered)[0].attrs['aria-label'],'عربي Download Voxloom');
  assert.doesNotMatch(rendered,/data-t|data-en|data-opaque/);
});

test('RTL identifiers keep their punctuation and related tokens together without changing the catalog contract', () => {
  const source = '<p data-t>macOS 13.1+ · <a href="/pull/205">#205</a></p>';
  const [key] = extractMessages(source);
  assert.equal(key, '{1} {2}+ · {3}#{4}{/3}');
  const result = translateHtml(source, {[key]: '{3}#{4}{/3} & <مرجع> · {1} {2}+'}, {rtl:true});
  assert.equal(result, '<p><a href="/pull/205"><bdi lang="en" dir="ltr">#205</bdi></a> &amp; &lt;مرجع&gt; · <bdi lang="en" dir="ltr">macOS 13.1+</bdi></p>');
});

test('RTL model references stay together even when the catalog uses separate placeholders', () => {
  const source = '<p data-t>Parakeet v2 and v3; Qwen3 0.6B Q4_K_M</p>';
  const [key] = extractMessages(source);
  assert.equal(key, 'Parakeet v{1} and v{2}; {3} {4}');
  const html = translateHtml(source, {[key]: 'Parakeet v{1} وv{2}؛ {3} {4}'}, {rtl:true});
  for (const name of ['Parakeet v2', 'v3', 'Qwen3 0.6B Q4_K_M']) {
    assert.ok(html.includes(`<bdi lang="en" dir="ltr">${name}</bdi>`), name);
  }
});

test('letter animation preserves complete graphemes and intact mode never splits connected writing', () => {
  assert.match(letterHtml('e\u0301!'),/data-l="é"/);
  assert.doesNotMatch(letterHtml('e\u0301!'),/data-l="́"/);
  const source = '<span data-t-letters="Say your first sentence."></span>';
  for (const text of ['अपना पहला वाक्य बोलें।','قل جملتك الأولى.','আপনার প্রথম বাক্য বলুন।','ਆਪਣਾ ਪਹਿਲਾ ਵਾਕ ਬੋਲੋ।','اپنا پہلا جملہ بولیں۔']) {
    assert.equal(translateHtml(source,{'Say your first sentence.':text},{intactLetters:true}),`<span>${text}</span>`);
  }
});

test('closing animation timing counts the same graphemes as its generated glyphs', () => {
  const catalog={...JSON.parse(readFileSync(`${root}/i18n/fr.json`,'utf8')), 'Say your first sentence.':'e\u0301!'};
  const html=renderPage(readFileSync(`${root}/index.html`,'utf8'),'index.html',locales.find(l=>l.tag==='fr'),catalog);
  const say=nodes(html).find(n=>n.attrs.class==='ll-line say');
  assert.equal(say.attrs.style,'--L:2');
  assert.equal(nodes(html.slice(say.innerStart,say.innerEnd)).filter(n=>n.tag==='i').length,2);
});

test('technical isolates remain one text-flow item inside flex captions and download controls', () => {
  for (const cls of ['btn master','edition','ll-tag','t-eyebrow','rel-signed','receipt-kicker','logo']) {
    const html=`<p class="${cls}" data-t>Download Voxloom v0.6.0 for macOS</p>`;
    const catalog=Object.fromEntries(extractMessages(html).map(key=>[key,`عربي ${key}`]));
    const result=translateHtml(html,catalog,{rtl:true});
    const tree=parseHtml(result).children[0];
    assert.equal(tree.children.length,1,'separate isolates must not become separate flex items');
    assert.equal(tree.children[0].attrs.class,'message-copy');
    assert.equal(nodes(result).filter(n=>n.tag==='bdi').length,3);
  }
});

test('translated reference text inherits the page language; hreflang describes only its English target', async () => {
  const built=await renderSite({root,flag:''});
  for (const locale of locales.slice(1)) {
    const html=built[`${locale.prefix}/privacy.html`];
    const link=nodes(html).find(n=>n.tag==='a' && n.attrs.href==='/privacy.html');
    assert.equal(link.attrs.hreflang,'en');
    assert.equal(link.attrs.lang,undefined);
    assert.equal(link.attrs.dir,undefined);
  }
});

test('all new static pages expose language/direction and every native link has independent direction', async () => {
  const built = await renderSite({root,flag:''});
  const additions = [['hi','hi','ltr'],['ar','ar','rtl'],['bn','bn','ltr'],['id','id','ltr'],['ur','ur','rtl'],['pa-Guru','pa-guru','ltr'],['pa-Arab','pa-arab','rtl']];
  for (const [tag,prefix,dir] of additions) for (const file of ['index.html','privacy.html','download.html','get-mac.html','changelog.html']) {
    const html = built[`${prefix}/${file}`], all=nodes(html);
    assert.equal(all.find(n=>n.tag==='html').attrs.lang,tag);
    assert.equal(all.find(n=>n.tag==='html').attrs.dir,dir,`${tag}/${file}`);
    for (const n of all.filter(n=>n.attrs.hreflang && n.tag==='a' && n.attrs.lang)) assert.equal(n.attrs.dir,['ar','ur','pa-Arab'].includes(n.attrs.lang)?'rtl':'ltr');
    if (dir==='rtl') {
      assert.ok(all.some(n=>n.tag==='bdi' && n.attrs.dir==='ltr' && n.attrs.lang==='en'));
      for (const n of all.filter(n=>n.tag==='code' || n.tag==='kbd' || n.attrs.lang==='en')) assert.equal(n.attrs.dir,'ltr',html.slice(n.start,n.innerStart));
      assert.doesNotMatch(all.filter(n=>n.tag==='meta').map(n=>n.attrs.content).join(' '),/<bdi/);
    }
    if (file==='index.html' && tag!=='id') {
      const say=all.find(n=>n.attrs.class==='ll-line say');
      const catalog=JSON.parse(readFileSync(`${root}/i18n/${tag}.json`,'utf8'));
      assert.equal(decode(html.slice(say.innerStart,say.innerEnd)),catalog['Say your first sentence.']);
    }
  }
});
