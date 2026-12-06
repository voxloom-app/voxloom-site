// Optional development QA. Supply an existing Playwright installation; no site dependency.
// QA_OUTPUT must be an external evidence directory. Build public/ before running.
import assert from 'node:assert/strict';
import { runReviewQA } from './review-browser-qa.mjs';
import { runRTLLayoutQA } from './rtl-browser-qa.mjs';
import { runPickerQA, runPreferenceQA, pickerGeometry, runScriptQA } from './language-browser-qa.mjs';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const output = resolve(process.env.QA_OUTPUT || '');
assert.ok(process.env.QA_OUTPUT && output !== root && !output.startsWith(root + sep), 'Set QA_OUTPUT outside the repository');
// Immutable per-mode build directories allow QA without test builds replacing public/.
const siteRoot = resolve(process.env.QA_SITE_DIR || resolve(root,'public'));
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href : 'playwright');
const browser = await chromium.launch({ headless: true, ...(process.env.QA_BROWSER_CHANNEL ? {channel:process.env.QA_BROWSER_CHANNEL} : {}) });
await writeFile(resolve(output,'runtime.json'),JSON.stringify({node:process.version,execPath:process.execPath,browser:browser.version(),siteRoot},null,2));
const types = { '.js':'text/javascript', '.html':'text/html', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon', '.webmanifest':'application/manifest+json' };
const server = createServer(async (req,res) => {
  const path = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  const file = resolve(siteRoot,'.'+(path === '/' ? '/index.html' : path));
  if (!file.startsWith(siteRoot+sep)) { res.writeHead(404).end(); return; }
  try { const bytes = await readFile(file); res.writeHead(200,{'Content-Type':types[extname(file)] || 'text/plain'}); res.end(bytes); }
  catch { res.writeHead(404).end(); }
});
await new Promise((done)=>server.listen(0,'127.0.0.1',done));
const base = `http://127.0.0.1:${server.address().port}`;
const locales = ['','fr','es','de','it','pt-br','ja','ko','zh-hans','zh-hant','hi','ar','bn','id','ur','pa-guru','pa-arab','ru','uk','pl','nl'];
const pages = ['index.html','download.html','get-mac.html','privacy.html','changelog.html'];
const widths = (process.env.QA_WIDTHS || '1440,1024,800,390,360,320').split(',').map(Number);
const issues = [], receipts = [], errors = [], blocked = [], fonts = [];
let screenshots = 0;

async function checkFrenchMailTitle() {
  const page = await browser.newPage({ viewport:{width:360,height:640}, reducedMotion:'no-preference' });
  try {
    await page.goto(`${base}/fr/index.html`);
    await page.evaluate(() => document.fonts.ready);
    const { opacity, visible, text, buttonBox, labelBox, frameLeft, frameRight } =
      await page.locator('.ll-mail').evaluate(scene => {
        // Freeze the Mail scene in its visible slot, after its fade-in.
        const animation = scene.getAnimations().find(a => a.animationName === 'll-scene');
        animation.pause();
        animation.currentTime = animation.effect.getTiming().delay + 1000;
        const frame = scene.closest('.ll-win');
        const frameLeft = frame.getBoundingClientRect().left + frame.clientLeft;
        const button = scene.querySelector('.ll-btn');
        const label = document.createRange();
        label.selectNodeContents(button);
        return {
          opacity: getComputedStyle(scene).opacity,
          visible: button.checkVisibility({opacityProperty:true, visibilityProperty:true}),
          text: button.textContent.trim(),
          buttonBox: button.getBoundingClientRect().toJSON(),
          labelBox: label.getBoundingClientRect().toJSON(),
          frameLeft,
          frameRight: frameLeft + frame.clientWidth,
        };
      });
    assert.equal(opacity, '1', 'The Mail scene must be fully visible');
    assert.equal(text, 'Envoyer');
    assert.ok(visible, 'Envoyer must be visible at 360px');
    assert.ok(buttonBox.left >= frameLeft - 1 && buttonBox.right <= frameRight + 1,
      `Envoyer button at 360px: [${buttonBox.left}, ${buttonBox.right}] exceeds frame [${frameLeft}, ${frameRight}]`);
    assert.ok(labelBox.width > 0 && labelBox.left >= buttonBox.left && labelBox.right <= buttonBox.right,
      `Envoyer label at 360px: [${labelBox.left}, ${labelBox.right}] exceeds button [${buttonBox.left}, ${buttonBox.right}]`);
  } finally {
    await page.close();
  }
}

try {
  await checkFrenchMailTitle();
  const review = await runReviewQA(browser, base, output);
  console.log(`${review.length} reconciled review regressions passed.`);
  if (!process.env.QA_REVIEW_ONLY) {
  const rtl = await runRTLLayoutQA(browser, base, output);
  console.log(`${rtl.length} RTL/LTR behavioral layout regressions passed.`);
  if (!process.env.QA_RTL_ONLY) {
  const scripts = await runScriptQA(browser, base, output);
  await writeFile(resolve(output,'script-qa.json'),JSON.stringify(scripts,null,2));
  const picker = await runPickerQA(browser, base, output);
  await writeFile(resolve(output, 'picker-qa.json'), JSON.stringify(picker, null, 2));
  const preference = await runPreferenceQA(browser, base);
  await writeFile(resolve(output, 'preference-qa.json'), JSON.stringify(preference, null, 2));
  if (process.env.QA_PICKER_ONLY) { console.log(`${picker.length} picker cases passed`); } else {
  const context = await browser.newContext({ locale:'en-US', reducedMotion:'reduce', viewport:{width:1440,height:960} });
  await context.route('**/*', (route)=>{
    if (!route.request().url().startsWith(base+'/')) {
      blocked.push(route.request().url());
      // Layout checks must retain the handoff document after its real timer.
      // Aborting a top-level navigation replaces it with a Chromium error page.
      // A synthetic 204 consumes the intercepted attempt without downloading or
      // replacing the document; redirect timing is exercised separately below.
      if (route.request().isNavigationRequest() && route.request().url() === 'https://github.com/voxloom-app/voxloom/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg') return route.fulfill({status:204,body:''});
      return route.abort();
    }
    return route.continue();
  });
  let page = await context.newPage();
  page.on('pageerror',(error)=>errors.push(String(error)));
  for (const scheme of ['dark','light']) {
    await page.emulateMedia({colorScheme:scheme});
    for (const width of widths) {
      await page.setViewportSize({width,height:960});
      for (const locale of locales) for (const file of pages) {
        // Each handoff has a real navigation timer. Retire that page before the
        // next independent layout case so a late download cannot abort its goto.
        if (file === 'privacy.html') {
          await page.close();
          page = await context.newPage();
          page.on('pageerror',(error)=>errors.push(String(error)));
          await page.emulateMedia({colorScheme:scheme});
          await page.setViewportSize({width,height:960});
        }
        const path = `/${locale ? locale+'/' : ''}${file}`;
        await page.goto(base+path,{waitUntil:'load'});
        await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
        await page.evaluate(()=>document.fonts.ready);
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        const result = await page.evaluate(()=>{
          const nav = document.querySelector('nav.nav');
          const anchors = [...nav.querySelectorAll('a')].map((a)=>({text:a.textContent.trim(),r:a.getBoundingClientRect().toJSON()}));
          const overlaps = [];
          for (let i=0;i<anchors.length;i++) for(let j=i+1;j<anchors.length;j++) {
            const a=anchors[i].r,b=anchors[j].r;
            if (Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1) overlaps.push([anchors[i].text,anchors[j].text]);
          }
          const outside = anchors.filter(({r})=>r.left < -1 || r.right > innerWidth+1 || r.top < nav.getBoundingClientRect().top-1 || r.bottom > nav.getBoundingClientRect().bottom+1).map(({text})=>text);
          const clipped = [];
          for (const element of document.querySelectorAll('.btn, .get, h1, h2, .perm, .opt, .art-bar, .receipt-controls label')) {
            if (!element.checkVisibility({checkVisibilityCSS:true}) || !element.textContent.trim()) continue;
            const range = document.createRange(); range.selectNodeContents(element);
            const text = range.getBoundingClientRect(), r = element.getBoundingClientRect();
            // Detect glyphs beyond a clipping ancestor, not tight but visible line boxes.
            for (let ancestor=element; ancestor && ancestor!==document.body; ancestor=ancestor.parentElement) {
              const css=getComputedStyle(ancestor), box=ancestor.getBoundingClientRect();
              if (['hidden','clip','auto','scroll'].includes(css.overflowX) && (text.left<box.left-1 || text.right>box.right+1)) { clipped.push(element.textContent.trim()); break; }
            }
          }
          const legend = document.querySelector('.receipt-controls legend');
          if (legend && legend.checkVisibility({checkVisibilityCSS:true})) {
            const l=legend.getBoundingClientRect();
            for (const label of document.querySelectorAll('.receipt-controls label')) {
              const r=label.getBoundingClientRect();
              if (Math.min(l.bottom,r.bottom)-Math.max(l.top,r.top)>1) overlaps.push(['retention legend',label.textContent.trim()]);
            }
          }
          const bidi = document.documentElement.dir === 'rtl' ? [...document.querySelectorAll('[lang="en"][dir="ltr"]')].filter(el=>getComputedStyle(el).direction!=='ltr' || getComputedStyle(el).unicodeBidi!=='isolate').map(el=>el.outerHTML.slice(0,160)) : [];
          return {width:innerWidth,scroll:document.documentElement.scrollWidth,overlaps,outside,clipped,bidi,language:document.documentElement.lang,direction:document.documentElement.dir};
        });
        assert.equal(result.language.toLowerCase(), locale || 'en', `wrong document language at ${path}`);
        const receipt = {path,scheme,width,...result}; receipts.push(receipt);
        if (scheme === 'dark' && [1440,320].includes(width) && file === 'index.html' && ['ja','ko','zh-hans','zh-hant','hi','ar','bn','id','ur','pa-guru','pa-arab'].includes(locale)) {
          const session=await context.newCDPSession(page);
          await session.send('DOM.enable'); await session.send('CSS.enable');
          const {root:document}=await session.send('DOM.getDocument');
          const {nodeId}=await session.send('DOM.querySelector',{nodeId:document.nodeId,selector:'h1'});
          const receipt=await session.send('CSS.getPlatformFontsForNode',{nodeId});
          assert.ok(receipt.fonts.length);
          fonts.push({locale,width,...receipt}); await session.detach();
        }
        if (result.scroll>width+1 || result.overlaps.length || result.outside.length || result.clipped.length || result.bidi.length) {
          issues.push(receipt);
          if (screenshots++ < 12) await page.screenshot({path:resolve(output,`issue-${locale||'en'}-${file}-${width}-${scheme}.png`)});
        }
        if (((file === 'index.html' || file === 'download.html') && ((width === 1440 && scheme === 'dark') || (width === 360 && scheme === 'light'))) || (locale === 'it' && file === 'privacy.html' && width === 320 && scheme === 'dark')) {
          await page.screenshot({path:resolve(output,`${locale||'en'}-${file}-${width}-${scheme}.png`)});
        }
        assert.equal(await page.locator('#languages a:visible').count(),0);
        assert.equal(await page.locator('.nav .language-link, .nav [hreflang]').count(),0);
        receipt.picker = await pickerGeometry(page, width);
        if (file === pages.at(-1) && locale === locales.at(-1)) await writeFile(resolve(output,'browser-qa-progress.json'),JSON.stringify({cases:receipts.length,issues,errors,receipts,blocked,fonts},null,2));
      }
    }
  }
  await writeFile(resolve(output,'browser-qa.json'),JSON.stringify({cases:receipts.length,issues,errors,receipts,blocked,fonts},null,2)+'\n');
  assert.equal(receipts.length,locales.length*pages.length*widths.length*2,'complete layout matrix');
  // No-JS equivalent-page navigation, keyboard access, fragments and real textarea behavior.
  const noJs = await browser.newContext({javaScriptEnabled:false,reducedMotion:'reduce',viewport:{width:360,height:900}});
  await noJs.route('**/*',route=>route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  const plain = await noJs.newPage();
  await plain.goto(base+'/fr/privacy.html');
  await plain.locator('#languages summary').focus();
  await plain.keyboard.press('Enter');
  assert.equal(await plain.locator('#languages').evaluate(el=>el.open),true);
  await plain.locator('#languages a[lang="ja"]').click();
  assert.ok(plain.url().endsWith('/ja/privacy.html'));
  await plain.goto(base+'/de/download.html#practice-h');
  await plain.locator('#voice-proof').fill('Synthetic QA text');
  assert.equal(await plain.locator('#voice-proof').inputValue(),'Synthetic QA text');
  assert.equal(await plain.locator('label.reel-pause').isVisible(),false, 'Reduced motion needs no pause control');
  await plain.emulateMedia({reducedMotion:'no-preference'});
  await plain.locator('label.reel-pause').click();
  assert.equal(await plain.locator('#reel-pause').isChecked(),true);
  await plain.goto(base+'/ko/get-mac.html');
  await plain.locator('#languages summary').click();
  await plain.locator('#languages a[lang="fr"]').click();
  assert.ok(plain.url().endsWith('/fr/download.html'));
  await noJs.close();
  // Exercise the actual download timer without issuing a remote download request.
  const downloads = [], timing = [];
  for (const javaScriptEnabled of [true,false]) {
    const ctx = await browser.newContext({javaScriptEnabled});
    const start = Date.now();
    await ctx.route('**/*',route=>{
      if (route.request().url().startsWith(base+'/')) return route.continue();
      downloads.push(route.request().url()); timing.push({javaScriptEnabled,elapsed:Date.now()-start}); return route.abort();
    });
    const p=await ctx.newPage(); await p.goto(base+'/ja/get-mac.html');
    for(let attempts=0;downloads.length < (javaScriptEnabled?1:2) && attempts<50;attempts++) await new Promise(r=>setTimeout(r,100));
    await ctx.close();
  }
  assert.equal(downloads.length,2);
  assert.ok(downloads.every(url=>url === 'https://github.com/voxloom-app/voxloom/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg'));
  assert.ok(timing.every(({elapsed})=>elapsed>=900 && elapsed<4000));
  assert.equal(errors.length,0,errors.join('\n'));
  await writeFile(resolve(output,'browser-qa.json'),JSON.stringify({cases:receipts.length,issues,errors,receipts,downloads,timing,blocked,fonts},null,2)+'\n');
  console.log(`${receipts.length} layout cases; ${issues.length} issues; no-JS navigation/practice/pause and both download paths exercised.`);
  assert.equal(issues.length,0,`See ${resolve(output,'browser-qa.json')}`);
  }
  }
  }
} finally { await browser.close(); await new Promise(done=>server.close(done)); }
