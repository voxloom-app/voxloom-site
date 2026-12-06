// Focused regressions for reconciled VOXL-009 review findings; no remote assets/downloads.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { locales } from './i18n.mjs';
import { checkRTLDetails } from './rtl-detail-qa.mjs';
import { checkLocalizedLayout } from './localized-layout-qa.mjs';
export async function runReviewQA(browser, base, output, groups = [1,2,3,4,5,6,7,8,9]) {
  const checks = [], errors = [];
  async function check(page, name, actual, verify) {
    try { verify(); checks.push({name, passed:true, actual}); }
    catch (error) {
      checks.push({name, passed:false, actual, error:error.message});
      await page.screenshot({path:resolve(output, `review-failure-${checks.length}.png`), fullPage:true});
    }
    await writeFile(resolve(output,'review-qa.json'),JSON.stringify({checks,errors},null,2));
  }
  const ctx = await browser.newContext({locale:'en-US',reducedMotion:'reduce',viewport:{width:1440,height:960}});
  ctx.setDefaultTimeout(7000);
  await ctx.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.fulfill({status:204,body:''}));
  ctx.on('page', page => page.on('pageerror', e => errors.push(String(e))));
  // Independent loads never share the real-timer get-mac page.
  let page;
  async function load(prefix, file, width=1440, height=960) {
    if (page) await page.close();
    page = await ctx.newPage();
    await page.setViewportSize({width,height});
    await page.goto(`${base}/${prefix ? prefix+'/' : ''}${file}`);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('lang'), locales.find(l => l.prefix === prefix).tag);
    return page;
  }
  try {
    if (groups.includes(1)) for (const locale of locales) for (const file of ['index.html','download.html','get-mac.html','privacy.html','changelog.html']) {
      await load(locale.prefix,file);
      const actual = await page.title();
      await check(page,`G1 title ${locale.tag}/${file}`,actual,()=>assert.doesNotMatch(actual,/[<>]/));
    }
    if (groups.includes(2)) for (const prefix of ['', 'ar', 'ur', 'pa-arab']) {
      await load(prefix,'changelog.html');
      for (const version of ['020','030','040','050','060']) {
        await page.locator(`label[for="dv-${version}"]`).click();
        const actual = await page.locator('.dv-panel:visible .dv-range b').evaluate(el => {
          const text=el.textContent, versions=[...text.matchAll(/v[\d.]+/g)].map(m=>m[0]);
          const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT), positions=[];
          while(walker.nextNode()) { const node=walker.currentNode; for(const match of node.textContent.matchAll(/v[\d.]+/g)) {const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);positions.push(range.getBoundingClientRect().x);} }
          return {text,versions,positions,direction:getComputedStyle(el).direction};
        });
        await check(page,`G2 range ${prefix||'en'} ${version}`,actual,()=>{assert.equal(actual.positions.length,2);assert.ok(actual.positions[0]<actual.positions[1],'ordinary release chronology stays LTR');assert.ok(actual.versions[0]<actual.versions[1]);assert.ok(actual.text.includes('→'));});
      }
      await load(prefix,'download.html');
      const actual=await page.evaluate(()=>({paths:[...document.querySelectorAll('.permission-list dd b')].map(el=>el.textContent),keys:[...document.querySelectorAll('.frame p kbd')].map(el=>({text:el.textContent,x:el.getBoundingClientRect().x}))}));
      await check(page,`G2 settings and key order ${prefix||'en'}`,actual,()=>{assert.equal(actual.paths.length,2);for(const path of actual.paths) assert.ok(path.includes(prefix?'←':'→'),'settings path arrow faces the next RTL/LTR step');assert.deepEqual(actual.keys.map(k=>k.text),['Control','Shift','Space']);assert.ok(actual.keys[0].x<actual.keys[1].x && actual.keys[1].x<actual.keys[2].x,'key sequence stays LTR');});
    }
    if (groups.includes(3)) for (const [width,height] of [[1440,960],[900,960],[320,640],[568,320]]) for (const prefix of ['', 'ru','ar','ur','pa-arab']) {
      await load(prefix,'changelog.html',width,height);
      for (let index=0;index<5;index++) {
        const version=['020','030','040','050','060'][index];
        await page.locator(`label[for="dv-${version}"]`).click();
        const actual=await page.evaluate(()=>{
          const el=document.querySelector('.dv-nodes'), box=el.getBoundingClientRect(), css=getComputedStyle(el,'::after');
          const w=parseFloat(css.width), origin=parseFloat(css.transformOrigin), scale=new DOMMatrix(css.transform).a;
          // The narrow track spans the first four grid columns, anchored at inline start.
          const x=css.direction==='rtl' ? box.right-parseFloat(css.right)-w : box.left+parseFloat(css.left);
          const dots=[...el.querySelectorAll('label')].map(label=>{const r=label.getBoundingClientRect(),c=getComputedStyle(label,'::before');return r.x+parseFloat(c.left)+parseFloat(c.width)/2;});
          return {dots,ends:[x+origin-origin*scale,x+origin+(w-origin)*scale],origin,gradient:css.backgroundImage};
        });
        await check(page,`G3 picker ${prefix||'en'} ${width}x${height} ${version}`,actual,()=>{const ends=[...actual.ends].sort((a,b)=>a-b),wanted=[actual.dots[0],actual.dots[index]].sort((a,b)=>a-b);for(let n=0;n<2;n++)assert.ok(Math.abs(ends[n]-wanted[n])<1,'progress starts at the first dot and ends at the selected dot');});
      }
    }
    if (groups.includes(4)) for (const locale of locales.slice(1)) {
      await load(locale.prefix,'privacy.html');
      const actual=await page.locator('.locale-note a[href="/privacy.html"]').evaluate(el=>({text:el.textContent,lang:el.closest('[lang]').lang,dir:getComputedStyle(el).direction,hreflang:el.hreflang,ownLang:el.getAttribute('lang'),ownDir:el.getAttribute('dir')}));
      await check(page,`G4 reference ${locale.tag}`,actual,()=>{assert.equal(actual.lang,locale.tag);assert.equal(actual.dir,locale.dir);assert.equal(actual.hreflang,'en');assert.equal(actual.ownLang,null);assert.equal(actual.ownDir,null);});
    }
    if (groups.includes(5)) for (const width of [1440,900,320]) for (const prefix of ['', 'ar','ur','pa-arab']) for (const [file,selector] of [['changelog.html','.rel-v'],['download.html','.step-no'],['privacy.html','.pm-hf b,.pm-model:not(.pm-opt) b']]) {
      await load(prefix,file,width);
      if(file==='privacy.html') await page.locator('.route-fold summary').click();
      const actual=await page.locator(selector).evaluateAll(els=>els.map(el=>{const range=document.createRange();range.selectNodeContents(el);return {text:el.textContent,box:el.getBoundingClientRect().toJSON(),textBox:range.getBoundingClientRect().toJSON(),direction:getComputedStyle(el).direction,align:getComputedStyle(el).textAlign};}));
      await check(page,`G5 technical blocks ${prefix||'en'}/${file} ${width}`,actual,()=>{assert.ok(actual.length);for(const {box,textBox,direction} of actual){assert.ok(Math.abs(prefix?box.right-textBox.right:textBox.left-box.left)<1,'technical text aligns with surrounding page, not its own LTR start');if(prefix)assert.equal(direction,'ltr');}});
      if(prefix==='ar' && width===320) await page.locator(file==='changelog.html'?'.rel.latest':file==='privacy.html'?'.pmap':'.reel').screenshot({path:resolve(output,`g5-${file}-${width}.png`)});
    }
    if (groups.includes(6)) for (const width of [1440,320]) for (const prefix of ['hi','bn','pa-guru','ar','ur','pa-arab']) for (const file of ['index.html','download.html','privacy.html','changelog.html']) {
      await load(prefix,file,width);
      await page.evaluate(()=>{for(const el of document.querySelectorAll('details:not(#languages)'))el.open=true;});
      if(file==='download.html') { await page.emulateMedia({reducedMotion:'no-preference'});await page.locator('label.reel-pause').click(); }
      const actual=await page.evaluate(()=>{
        const script=/[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Arabic}]/u, samples=[];
        const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
        const sample=(el,text,pseudo=null)=>{const css=getComputedStyle(el,pseudo);samples.push({tag:el.tagName,cls:el.className,text:text.slice(0,90),pseudo,font:css.fontFamily,size:parseFloat(css.fontSize),line:parseFloat(css.lineHeight)||parseFloat(getComputedStyle(el).lineHeight),spacing:css.letterSpacing});};
        while(walker.nextNode()){const n=walker.currentNode,el=n.parentElement;if(!script.test(n.textContent)||!el.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})||el.closest('script,style'))continue;const r=document.createRange();r.selectNodeContents(n);if(r.getBoundingClientRect().width)sample(el,n.textContent);}
        for(const el of document.querySelectorAll('body *'))if(el.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}))for(const pseudo of ['::before','::after']){const css=getComputedStyle(el,pseudo);if(css.display!=='none'&&script.test(css.content))sample(el,css.content,pseudo);}
        for(const el of document.querySelectorAll('[placeholder]'))if(!el.value && script.test(el.placeholder) && el.checkVisibility())sample(el,el.placeholder,'::placeholder');
        return samples;
      });
      await check(page,`G6 typography ${prefix}/${file} ${width}`,actual,()=>{assert.ok(actual.length);for(const s of actual){assert.ok(s.spacing==='normal'||parseFloat(s.spacing)===0,`translated ${s.cls||s.tag}${s.pseudo||''} has tracking ${s.spacing}`);assert.ok(s.line/s.size>=1.39,`translated ${s.cls||s.tag} needs shaping line height`);}});
      if(file==='download.html') {
        await page.locator('.reel-head').screenshot({path:resolve(output,`g6-${prefix}-reel-${width}.png`)});
        await page.locator('.sound-desk').screenshot({path:resolve(output,`g6-${prefix}-desk-${width}.png`)});
        if(width===320) {
          const session=await ctx.newCDPSession(page),fonts=[];
          await session.send('DOM.enable');await session.send('CSS.enable');
          const {root}=await session.send('DOM.getDocument');
          for(const selector of ['.proof-field label','.reel-head .edition','.desk-head h2']) {
            const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});
            const receipt=await session.send('CSS.getPlatformFontsForNode',{nodeId});
            assert.ok(receipt.fonts.some(font=>font.glyphCount>0),'actual platform-font label receipt');fonts.push({selector,...receipt});
          }
          await writeFile(resolve(output,`g6-fonts-${prefix}.json`),JSON.stringify(fonts,null,2));await session.detach();
        }
      }
    }
    if (groups.includes(7)) for (const [width,height] of [[1440,960],[900,960],[320,640],[568,320]]) for (const prefix of ['', 'ar','ur','pa-arab']) for (const file of ['index.html','download.html','get-mac.html','privacy.html','changelog.html']) {
      await load(prefix,file,width,height);
      if(file==='privacy.html')await page.locator('.route-fold summary').click();
      const actual=await page.evaluate(()=>{
        const rect=el=>el.getBoundingClientRect().toJSON(), style=el=>getComputedStyle(el), rtl=document.documentElement.dir==='rtl';
        const start=(box,outer)=>rtl?outer.right-box.right:box.left-outer.left;
        const pseudo=(el,name)=>{const r=rect(el),c=getComputedStyle(el,name),s=style(el);return {left:r.left+parseFloat(s.borderLeftWidth)+parseFloat(c.left),right:r.left+parseFloat(s.borderLeftWidth)+parseFloat(c.left)+parseFloat(c.width)+(c.boxSizing==='border-box'?0:parseFloat(c.paddingLeft)+parseFloat(c.paddingRight)+parseFloat(c.borderLeftWidth)+parseFloat(c.borderRightWidth)),paddingStart:parseFloat(rtl?c.paddingRight:c.paddingLeft)};};
        const buttons=[...document.querySelectorAll('a.btn:not(.ghost)')].filter(el=>el.checkVisibility()).map(el=>{const c=style(el);return {text:el.textContent,start:parseFloat(rtl?c.paddingRight:c.paddingLeft),end:parseFloat(rtl?c.paddingLeft:c.paddingRight)};});
        const heading=document.querySelector('.reel-head h2');
        const receipt=document.querySelector('.file-receipt');
        const macLabel=document.querySelector('.pm-mac-label'),disk=document.querySelector('.pm-disk');
        const icons=[...document.querySelectorAll('.pm-flow .pm-node svg')].map(el=>({distance:start(rect(el),rect(el.closest('.pm-node')))}));
        const diffs=[...document.querySelectorAll('.dv-panel .dv-lines li:not(.hk)')].filter(el=>el.checkVisibility()).map(el=>({distance:start(pseudo(el,'::before'),rect(el)),css:style(el).paddingInlineStart}));
        const lists=[...document.querySelectorAll('.reference-body ol,.fine-body ul,.rel-body ul')].map(el=>({start:parseFloat(style(el).paddingInlineStart),end:parseFloat(style(el).paddingInlineEnd)}));
        const switches=[...document.querySelectorAll('.perm .sw')].map(el=>{const r=rect(el),outer=rect(el.parentElement);return {end:rtl?r.left-outer.left:outer.right-r.right};});
        const sizes=[...document.querySelectorAll('.opt .sz')].map(el=>{const r=rect(el),outer=rect(el.parentElement);return {end:rtl?r.left-outer.left:outer.right-r.right,text:el.textContent};});
        const verify=document.querySelector('.verify-command'),release=document.querySelector('.release-links > div');
        const releaseEnd=release? (rtl?rect(release).left-rect(release.parentElement).left:rect(release.parentElement).right-rect(release).right):null;
        return {sizes,verify:verify?parseFloat(rtl?style(verify).borderRightWidth:style(verify).borderLeftWidth):null,releaseEnd,scroll:document.documentElement.scrollWidth,buttons,heading:heading?start(rect(heading),rect(heading.parentElement)):null,receipt:receipt?{startBorder:parseFloat(rtl?style(receipt).borderRightWidth:style(receipt).borderLeftWidth),icon:start(pseudo(receipt.firstElementChild,'::before'),rect(receipt.firstElementChild))}:null,
          macLabel:macLabel?start(rect(macLabel),rect(macLabel.parentElement)):null,disk:disk?start(pseudo(disk,'::before'),rect(disk)):null,icons,diffs,lists,switches};
      });
      await check(page,`G7 logical geometry ${prefix||'en'}/${file} ${width}x${height}`,actual,()=>{
        assert.ok(actual.scroll<=width+1,'document remains within viewport');
        for(const b of actual.buttons)assert.ok(b.start>b.end,'asymmetric button space belongs beside its label, not its arrow');
        if(actual.heading!==null)assert.ok(Math.abs(actual.heading)<1,'reel heading stays at the reading start');
        if(actual.receipt){assert.equal(actual.receipt.startBorder,4);assert.ok(Math.abs(actual.receipt.icon)<1,'receipt icon sits at the reading start');}
        if(actual.macLabel!==null)assert.ok(Math.abs(actual.macLabel-19.5)<2,'Mac boundary label belongs at inline start');
        if(actual.disk!==null)assert.ok(Math.abs(actual.disk)<1,'disk label belongs at inline start');
        if(width<=900)for(const icon of actual.icons)assert.ok(icon.distance>=12 && icon.distance<=17,'narrow flow icon column follows reading direction');
        for(const d of actual.diffs)assert.ok(d.distance>10 && d.distance<23,'diff marker stays in the leading gutter');
        for(const l of actual.lists)assert.ok(l.start>=20 && l.end===0,'list marker gutter follows reading direction');
        for(const sw of [...actual.switches,...actual.sizes])assert.ok(sw.end<1,'switch/size remains on the trailing edge');
        if(actual.verify!==null)assert.equal(actual.verify,2,'verification accent follows page direction, not code direction');
        if(actual.releaseEnd!==null && width>759)assert.ok(Math.abs(actual.releaseEnd)<1,'release links retain trailing alignment');
      });
      if(prefix==='ar' && width===320 && ['download.html','privacy.html','changelog.html'].includes(file))await page.locator(file==='download.html'?'.reel':file==='privacy.html'?'.pmap':'.dv').screenshot({path:resolve(output,`g7-${file}-${width}.png`)});
    }
    if (groups.includes(8)) await checkRTLDetails(load, check);
    if (groups.includes(9)) for (const locale of locales) await checkLocalizedLayout(load, check, locale);
    if ([1,2,3,4,5,6,7].every(group => groups.includes(group))) {
      // Nearby positive controls: retained English artwork/tracking stays intentionally Latin.
      await load('ar','download.html',320,640);
      const artwork=await page.locator('.cue-slip p').evaluate(el=>({text:el.textContent,dir:getComputedStyle(el).direction,spacing:getComputedStyle(el).letterSpacing,marked:el.hasAttribute('data-connected')}));
      await check(page,'retained English artwork',artwork,()=>{assert.equal(artwork.text,'Testing,one two.');assert.equal(artwork.dir,'ltr');assert.ok(parseFloat(artwork.spacing)<0);assert.equal(artwork.marked,false);});
      // Real JS/noscript timer probes in English and RTL; intercept before any remote request.
      for(const javaScriptEnabled of [true,false])for(const prefix of ['', 'ar']) {
        const timerContext=await browser.newContext({javaScriptEnabled,reducedMotion:'reduce'});
        let resolveAttempt, deadline;
        const attempt=new Promise(done=>resolveAttempt=done);
        let started;
        await timerContext.route('**/*',async route=>{
          if(route.request().url().startsWith(base+'/'))return route.continue();
          const actual={url:route.request().url(),elapsed:Date.now()-started,javaScriptEnabled,prefix};
          await route.fulfill({status:204,body:''});resolveAttempt(actual);
        });
        const timerPage=await timerContext.newPage();
        try {
          started=Date.now();await timerPage.goto(`${base}/${prefix?prefix+'/':''}get-mac.html`);
          const actual=await Promise.race([attempt,new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('download timer did not fire')),5000);})]);
          await check(timerPage,`real download ${prefix||'en'} ${javaScriptEnabled?'js':'noscript'}`,actual,()=>{assert.equal(actual.url,'https://github.com/voxloom-app/voxloom/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg');assert.ok(actual.elapsed>=900 && actual.elapsed<4000);});
          await timerPage.locator('#languages summary').click();
          await timerPage.locator('#languages a[lang="ur"]').click();
          await timerPage.waitForURL(base+'/ur/download.html');
          await check(timerPage,`post-timer manual guide ${prefix||'en'} ${javaScriptEnabled?'js':'noscript'}`,new URL(timerPage.url()).pathname,()=>assert.equal(new URL(timerPage.url()).pathname,'/ur/download.html'));
        } finally {clearTimeout(deadline);await timerContext.close();}
      }
    }
  } finally { await ctx.close(); }
  const report={completed:true,checks,errors,passed:checks.filter(c=>c.passed).length,failed:checks.filter(c=>!c.passed).length};
  await writeFile(resolve(output,'review-qa.json'),JSON.stringify(report,null,2));
  assert.equal(errors.length,0,errors.join('\n'));
  assert.equal(report.failed,0,`See ${resolve(output,'review-qa.json')}`);
  return checks;
}
