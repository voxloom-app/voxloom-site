import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderSite } from '../scripts/site-build.mjs';
import { translateHtml, extractMessages, locales, parseHtml, walk } from '../scripts/i18n.mjs';
import { readFileSync } from 'node:fs';
const root = fileURLToPath(new URL('../', import.meta.url));

test('raw-text titles contain text, never isolation markup, in every page and analytics mode', async () => {
  for (const flag of ['', '1']) {
    const built = await renderSite({root, flag});
    const pages = Object.entries(built).filter(([name]) => name.endsWith('.html'));
    assert.equal(pages.length, 105);
    for (const [name, html] of pages) assert.doesNotMatch(html.match(/<title[^>]*>([\s\S]*?)<\/title>/)[1], /[<>]/, name);
  }
  const html = '<title data-t>Voxloom &amp; privacy</title><p data-t-attr="title" title="Voxloom &amp; privacy"></p>';
  const catalog = Object.fromEntries(extractMessages(html).map(k => [k, '{1} & <unsafe> "quoted"']));
  const result = translateHtml(html, catalog, {rtl:true});
  assert.equal(result, '<title>Voxloom &amp; &lt;unsafe&gt; &quot;quoted&quot;</title><p title="Voxloom &amp; &lt;unsafe&gt; &quot;quoted&quot;"></p>');
});

test('RTL settings paths point downstream while release chronology retains its LTR arrow', () => {
  for(const tag of ['ar','ur','pa-Arab']) {
    const catalog=JSON.parse(readFileSync(`${root}/i18n/${tag}.json`,'utf8'));
    const paths=Object.entries(catalog).filter(([key])=>key.includes('→ Privacy'));
    assert.equal(paths.length,3);
    for(const [,value] of paths){assert.ok(value.includes('←'));assert.ok(!value.includes('→'));}
    for(const [key,value] of Object.entries(catalog).filter(([key])=>key.startsWith('{1}{2} → {3}')))assert.ok(value.includes('→'),key);
  }
});

test('connected-script markers follow actual text/placeholder content and leave retained Latin artwork intact', async () => {
  const built=await renderSite({root,flag:''});
  for(const locale of locales.filter(l=>['hi','bn','pa-Guru','ar','ur','pa-Arab'].includes(l.tag))) {
    const html=built[`${locale.prefix}/download.html`],all=[];
    walk(parseHtml(html),n=>all.push(n));
    for(const predicate of [n=>n.tag==='textarea',n=>n.attrs.class==='tryout-lead',n=>n.attrs.for==='voice-proof']) {
      const el=all.find(predicate);
      assert.ok(Object.hasOwn(el.attrs,'data-connected') || all.some(n=>n.start>el.start && n.end<el.end && Object.hasOwn(n.attrs,'data-connected')));
    }
    const cue=all.find(n=>n.attrs.class==='cue-slip');
    const english=all.find(n=>n.start>cue.start && n.end<cue.end && n.tag==='p');
    assert.ok(!Object.hasOwn(english.attrs,'data-connected'));
    assert.ok(all.filter(n=>n.attrs.class==='step-no').every(n=>!Object.hasOwn(n.attrs,'data-connected')));
  }
});

test('reviewed non-artwork selectors keep their inline geometry logical', () => {
  const guarded={
    'install.css':['.reel-head h2','.manual a.btn:not(.ghost)','.sw','.sz','.file-receipt','.file-receipt > div:first-child','.file-receipt > div:first-child::before','.release-links > div','.reference-body ol','.verify-command'],
    'home.css':['a.btn.master'],
    'privacy.css':['.receipt-action .btn','.route-fold summary span'],
    'trust.css':['.pm-mac-label','.pm-disk::before','.fine-body ul','.rel-body ul','.t-end .btn','.rel-meta .btn:not(.rel-old)','.pm-flow > .pm-node','.pm-flow .pm-node svg'],
    'changelog.css':['.lg-band a.btn','.dv-lines li','.dv-lines li::before','.dv-lines .hk','.dv-nodes label'],
  };
  for(const [file,selectors] of Object.entries(guarded)) {
    const css=readFileSync(`${root}/${file}`,'utf8'),seen=new Set();
    for(const [,head,body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for(const selector of head.trim().split(',').map(s=>s.trim())) if(selectors.includes(selector)) {
      seen.add(selector);
      assert.doesNotMatch(body,/(?:^|;)\s*(?:left|right|padding-left|padding-right|margin-left|margin-right|border-left|border-right)\s*:/,`${file} ${selector}`);
    }
    for(const selector of selectors)assert.ok(seen.has(selector),`${file} selector guard must not silently stop matching ${selector}`);
  }
});
