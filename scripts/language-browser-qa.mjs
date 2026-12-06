import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

export async function runScriptQA(browser, base, output) {
  const receipts = [];
  for (const locale of ['hi','ar','bn','id','ur','pa-Guru','pa-Arab']) for (const [width,height] of [[1440,960],[320,640],[568,320]]) {
    const ctx = await browser.newContext({reducedMotion:'reduce',viewport:{width,height}});
    await ctx.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    const page = await ctx.newPage();
    try {
      await page.goto(`${base}/${locale.toLowerCase()}/index.html`);
      await page.evaluate(()=>document.fonts.ready);
      const sample = await page.evaluate(() => {
        const css = selector => { const s=getComputedStyle(document.querySelector(selector)); return {direction:s.direction,bidi:s.unicodeBidi,spacing:s.letterSpacing,lineHeight:s.lineHeight,font:s.fontFamily}; };
        return {lang:document.documentElement.lang,dir:document.documentElement.dir,scrollWidth:document.documentElement.scrollWidth,heading:css('h1'),artwork:css('.ll-field'),protected:[...document.querySelectorAll('[lang="en"][dir="ltr"]')].map(el=>({tag:el.tagName,direction:getComputedStyle(el).direction,bidi:getComputedStyle(el).unicodeBidi})),say:document.querySelector('.say').textContent,sayLetters:document.querySelectorAll('.say i').length};
      });
      const rtl=['ar','ur','pa-Arab'].includes(locale);
      assert.equal(sample.lang,locale);
      assert.equal(sample.dir,rtl?'rtl':'ltr');
      assert.ok(sample.scrollWidth<=width+1,JSON.stringify({locale,width,...sample}));
      assert.equal(sample.artwork.direction,'ltr','English artwork must not be mirrored');
      if (rtl) for (const value of sample.protected) {
        assert.equal(value.direction,'ltr');
        assert.equal(value.bidi,'isolate',JSON.stringify(value));
      }
      if (locale!=='id') {
        assert.ok(['0px','normal'].includes(sample.heading.spacing),sample.heading.spacing);
        assert.equal(sample.sayLetters,0,'connected scripts stay intact, including in reduced motion');
        assert.ok(sample.say.trim());
      }
      const session=await ctx.newCDPSession(page);
      await session.send('DOM.enable'); await session.send('CSS.enable');
      const {root}=await session.send('DOM.getDocument');
      const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'h1'});
      const fonts=await session.send('CSS.getPlatformFontsForNode',{nodeId});
      assert.ok(fonts.fonts.some(f=>f.glyphCount>0),'nonempty actual platform-font sample');
      await session.detach();
      await page.screenshot({path:resolve(output,`script-${locale}-${width}x${height}.png`)});
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('skip')),true,'first keyboard stop is the skip link');
      const skip=await page.locator('.skip').boundingBox();
      assert.ok(skip.x>=-1 && skip.x+skip.width<=width+1,'focused skip link is readable in either direction');
      await page.keyboard.press('Enter');
      assert.equal(new URL(page.url()).hash,'#main');
      await page.goto(`${base}/${locale.toLowerCase()}/download.html`);
      const installKeys=await page.locator('.a-say .keys').evaluate(el=>({direction:getComputedStyle(el).direction,keys:[...el.querySelectorAll('.k')].map(key=>({text:key.textContent,x:key.getBoundingClientRect().x}))}));
      assert.equal(installKeys.direction,'ltr','English install-artwork shortcut order is not mirrored');
      assert.ok(installKeys.keys[0].x<installKeys.keys[1].x && installKeys.keys[1].x<installKeys.keys[2].x,JSON.stringify(installKeys));
      receipts.push({locale,width,height,...sample,...fonts,installKeys});
      await writeFile(resolve(output,'script-qa-progress.json'),JSON.stringify(receipts,null,2));
    } catch (error) {
      await page.screenshot({path:resolve(output,`script-failure-${locale}-${width}x${height}.png`)});
      throw error;
    } finally {await ctx.close();}
  }
  return receipts;
}

export async function pickerGeometry(page, width) {
  const summary = page.locator('#languages summary');
  await summary.scrollIntoViewIfNeeded();
  assert.ok(await summary.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), 'footer control must be pointer reachable, including below the homepage download dock');
  await summary.click();
  const geometry = await page.evaluate(() => {
    const box = el => el.getBoundingClientRect().toJSON();
    const panel = document.querySelector('.language-panel');
    const options = [...panel.querySelectorAll('a')].map(a => {
      // Scroll the panel only: document scrolling must not conceal a clipped popover.
      panel.scrollTop = a.offsetTop - 12;
      const label = a.querySelector('span:first-child');
      const range = document.createRange(); range.selectNodeContents(label);
      const css = getComputedStyle(a), labelCss = getComputedStyle(label);
      const check = a.querySelector('.language-check');
      return {lang:a.lang,dir:css.direction,box:box(a),text:range.getBoundingClientRect().toJSON(),
        label:box(label),labelDirection:labelCss.direction,labelAlign:labelCss.textAlign,
        contentLeft:a.getBoundingClientRect().left + a.clientLeft + parseFloat(css.paddingLeft),
        contentRight:a.getBoundingClientRect().right - a.clientLeft - parseFloat(css.paddingRight),
        check:check ? box(check) : null};
    });
    panel.scrollTop = 0;
    return {panel:box(panel), summary:box(document.querySelector('#languages summary')), options,
      height:innerHeight,width:innerWidth,scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight};
  });
  assert.equal(geometry.options.length, 21);
  for (const r of [geometry.panel, ...geometry.options.flatMap(o => [o.box, o.text, ...(o.check ? [o.check] : [])])]) {
    assert.ok(r.left >= -1 && r.right <= width + 1 && r.top >= -1 && r.bottom <= geometry.height + 1, JSON.stringify(geometry));
    assert.ok(r.left >= geometry.panel.left - 1 && r.right <= geometry.panel.right + 1 || r === geometry.panel, JSON.stringify(geometry));
    assert.ok(r.top >= geometry.panel.top - 1 && r.bottom <= geometry.panel.bottom + 1, JSON.stringify(geometry));
  }
  assert.ok(geometry.panel.bottom <= geometry.summary.top, 'panel opens above footer control');
  for (const {box,lang,dir,label,labelDirection,labelAlign,contentLeft,contentRight,check} of geometry.options) {
    assert.equal(dir,['ar','ur','pa-Arab'].includes(lang)?'rtl':'ltr');
    assert.equal(labelDirection,dir,`${lang}: preserve native writing direction`);
    assert.ok(Math.abs(label.left-contentLeft)<=1,`${lang}: label must start at the item's left padding edge`);
    assert.ok(labelAlign==='left' || labelAlign==='start' && labelDirection==='ltr',`${lang}: align wrapped label text consistently`);
    if (check) {
      assert.ok(Math.abs(check.right-contentRight)<=1,`${lang}: current-language check stays at the right edge`);
      assert.ok(check.left>=label.right+7,`${lang}: check must not overlap the native label`);
    }
    if (width <= 600) assert.ok(box.height >= 44 && box.width >= 44);
  }
  await summary.click();
  return geometry;
}

export async function runPickerQA(browser, base, output) {
  const receipts = [];
  const names = {en:'English',fr:'Français',hi:'हिन्दी',ar:'العربية',bn:'বাংলা',id:'Bahasa Indonesia',ur:'اردو','pa-Guru':'ਪੰਜਾਬੀ (ਗੁਰਮੁਖੀ)','pa-Arab':'پنجابی (شاہ مکھی)',ru:'Русский',uk:'Українська',pl:'Polski',nl:'Nederlands'};
  for (const javaScriptEnabled of [false, true]) for (const [width,height] of [[1440,900],[390,900],[320,640],[568,320],[320,320]]) for (const file of ['privacy.html','index.html']) for (const locale of Object.keys(names)) {
    const context = await browser.newContext({ locale:'en-US', javaScriptEnabled, reducedMotion: 'reduce', viewport: {width, height} });
    await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    try {
      await page.goto(base + '/' + (locale === 'en' ? '' : locale.toLowerCase()+'/') + file);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('.nav .language-link, .nav [hreflang], .nav [href="#languages"]').count(), 0, 'no header language UI');
      assert.equal(await page.locator('#languages').evaluate(el => el.tagName), 'DETAILS');
      assert.equal(await page.locator('#languages').getAttribute('open'), null);
      assert.equal(await page.locator('#languages a:visible').count(), 0, 'closed control is compact');
      assert.equal(await page.locator('#languages summary').innerText(), names[locale]);
      const geometry = await pickerGeometry(page, width);
      await page.locator('#languages summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#languages').evaluate(el => el.open), true);
      assert.equal(await page.locator('#languages a[aria-current]').getAttribute('lang'), locale);
      assert.equal(await page.locator('#languages .language-check').count(), 1);
      await page.screenshot({path:resolve(output, `picker-${locale}-${file}-${width}x${height}-${javaScriptEnabled ? 'js' : 'nojs'}.png`)});
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.lang), 'en');
      await page.locator('#languages a[lang="ja"]').click();
      await page.waitForURL('**/ja/' + file);
      receipts.push({width, height, file, locale, javaScriptEnabled, geometry, pointerPagePreservation:true, keyboard:true});
      await writeFile(resolve(output,'picker-qa-progress.json'),JSON.stringify(receipts,null,2));
    } catch (error) {
      await page.screenshot({path:resolve(output,`picker-failure-${locale}-${file}-${width}x${height}.png`)});
      throw error;
    } finally { await context.close(); }
  }
  return receipts;
}

export async function runPreferenceQA(browser, base) {
  const receipts = [];
  const cases = [
    {name:'French browser', languages:['fr-FR'], path:'/', expected:'/fr/index.html'},
    {name:'French Canadian browser', languages:['fr-CA'], path:'/', expected:'/fr/index.html'},
    {name:'ordered preferences', languages:['zz-ZZ','zh-Latn','ja-JP'], path:'/', expected:'/ja/index.html'},
    {name:'saved English wins', saved:'en', path:'/', expected:'/'},
    {name:'saved Korean wins', saved:'ko', path:'/', expected:'/ko/index.html'},
    {name:'explicit localized privacy', saved:'ko', path:'/ja/privacy.html', expected:'/ja/privacy.html'},
    {name:'direct English privacy', saved:'fr', path:'/privacy.html', expected:'/privacy.html'},
    {name:'direct English download', saved:'fr', path:'/download.html', expected:'/download.html'},
    {name:'direct English changelog', saved:'fr', path:'/changelog.html', expected:'/changelog.html'},
    {name:'explicit localized home does not save', saved:'ko', path:'/ja/index.html', expected:'/ja/index.html'},
    {name:'invalid saved value', saved:'https://evil.test/', path:'/?lang=//evil.test#main', expected:'/fr/index.html?lang=//evil.test#main'},
    {name:'future stored locale', saved:'zz-Future', path:'/', expected:'/fr/index.html'},
    {name:'unsupported browser', languages:['xx-ZZ'], path:'/', expected:'/'},
    {name:'index alias preserves query fragment', path:'/index.html?campaign=one#main', expected:'/fr/index.html?campaign=one#main'},
    {name:'English URL signal wins blocked storage', blocked:true, path:'/?lang=en#main', expected:'/?lang=en#main'},
    {name:'invalid query is not a redirect', path:'/?lang=https%3A%2F%2Fevil.test', expected:'/fr/index.html?lang=https%3A%2F%2Fevil.test'},
    ...[['hi-IN','hi'],['ar-EG','ar'],['bn-BD','bn'],['id-ID','id'],['ur-PK','ur'],['pa','pa-guru'],['pa-IN','pa-guru'],['pa-PK','pa-arab'],['pa-Guru-PK','pa-guru'],['pa-Arab-IN','pa-arab']].map(([language,prefix])=>({name:`new browser ${language}`,languages:[language],path:'/',expected:`/${prefix}/index.html`})),
    {name:'unsupported new scripts skip in order',languages:['hi-Latn','ar-Latn','bn-Latn','id-Arab','ur-Latn','pa-Latn','pa-PK'],path:'/',expected:'/pa-arab/index.html'},
    {name:'new saved script choice wins browser region',saved:'pa-Guru',languages:['pa-PK'],path:'/',expected:'/pa-guru/index.html'},
    {name:'new explicit localized deep link wins saved choice',saved:'ar',languages:['pa-PK'],path:'/bn/privacy.html',expected:'/bn/privacy.html'},
    ...[['ru-RU','ru'],['uk-UA','uk'],['pl-PL','pl'],['nl-NL','nl'],['nl-BE','nl']].map(([language,prefix])=>({name:`European browser ${language}`,languages:[language],path:'/',expected:`/${prefix}/index.html`})),
    {name:'unsupported European scripts skip in order',languages:['ru-Latn','uk-Latn','pl-Cyrl','nl-Arab','uk-UA'],path:'/',expected:'/uk/index.html'},
  ];
  for (const scenario of cases) {
    const ctx = await browser.newContext({reducedMotion:'reduce'});
    await ctx.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    await ctx.addInitScript(({languages,saved,blocked}) => {
      Object.defineProperty(navigator, 'languages', {get:() => languages || ['fr-FR']});
      if (blocked) Object.defineProperty(window, 'localStorage', {get(){throw new Error('blocked');}});
      else if (saved !== undefined && !sessionStorage.getItem('qa-seeded')) {
        localStorage.setItem('voxloom-language', saved);
        sessionStorage.setItem('qa-seeded', '1');
      }
    }, scenario);
    const page = await ctx.newPage();
    try {
      await page.goto(base + scenario.path);
      await page.waitForURL(base + scenario.expected);
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true', {timeout:3000});
      if (!scenario.blocked) assert.equal(await page.evaluate(() => localStorage.getItem('voxloom-language')), scenario.saved ?? null, 'visiting a URL must not write preference');
      receipts.push({name:scenario.name, url:page.url()});
    } finally {await ctx.close();}
  }
  // Actual pointer selections, persistence, dismissals and replacement-history behavior.
  for (const blocked of [false,true]) {
    const ctx = await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:900}});
    await ctx.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    await ctx.addInitScript(blocked => {
      Object.defineProperty(navigator,'languages',{get:()=>['fr-FR']});
      if (blocked) Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked');}});
    }, blocked);
    const page = await ctx.newPage();
    try {
      await page.goto(base+'/privacy.html');
      await page.goto(base+'/index.html?campaign=one#main');
      await page.waitForURL(base+'/fr/index.html?campaign=one#main');
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      await page.goBack();
      assert.equal(new URL(page.url()).pathname,'/privacy.html', 'replacement must not leave root in Back history');
      await page.goto(base+'/fr/index.html?campaign=one#main');
      const summary = page.locator('#languages summary');
      await summary.scrollIntoViewIfNeeded(); await summary.focus(); await page.keyboard.press('Space');
      assert.equal(await page.locator('#languages').evaluate(el=>el.open),true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#languages').evaluate(el=>el.open),false);
      assert.equal(await summary.evaluate(el=>el===document.activeElement),true);
      await summary.click(); await page.mouse.click(5,5);
      assert.equal(await page.locator('#languages').evaluate(el=>el.open),false);
      await summary.click(); await page.locator('#languages a[lang="en"]').click();
      await page.waitForURL(base+'/?campaign=one&lang=en#main');
      await page.reload();
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      assert.equal(new URL(page.url()).pathname,'/');
      if (!blocked) assert.equal(await page.evaluate(()=>localStorage.getItem('voxloom-language')),'en');
      await page.locator('#languages summary').click();
      await page.locator('#languages a[lang="ja"]').click();
      await page.waitForURL(base+'/ja/index.html?campaign=one#main');
      if (!blocked) {
        assert.equal(await page.evaluate(()=>localStorage.getItem('voxloom-language')),'ja');
        await page.goto(base+'/'); await page.waitForURL(base+'/ja/index.html');
      }
      receipts.push({name:'selection, Escape, outside click, English reload, query/hash, Back',blocked});
    } finally {await ctx.close();}
  }
  for (const javaScriptEnabled of [false,true]) {
    const ctx = await browser.newContext({javaScriptEnabled,reducedMotion:'reduce'});
    const downloads = [];
    await ctx.route('**/*',route => {
      if (route.request().url().startsWith(base+'/')) return route.continue();
      downloads.push(route.request().url()); return route.abort();
    });
    const page = await ctx.newPage();
    try {
      await page.goto(base+'/ja/get-mac.html');
      await page.locator('#languages summary').click();
      await page.locator('#languages a[lang="fr"]').click();
      await page.waitForURL(base+'/fr/download.html');
      await page.waitForTimeout(1300);
      assert.equal(downloads.length,0, 'changing handoff language must cancel the old page timer, not repeat download');
      receipts.push({name:'handoff language routes to guide without download repeat',javaScriptEnabled});
    } finally {await ctx.close();}
  }
  // A real handoff timer can fire while a visitor is still using the picker.
  // Keep the DOM alive with an intercepted 204, not an aborted-navigation error.
  const handoffContext = await browser.newContext({reducedMotion:'reduce'});
  let attempted;
  const attempt = new Promise(resolve => { attempted = resolve; });
  await handoffContext.route('**/*', async route => {
    if (route.request().url().startsWith(base+'/')) return route.continue();
    assert.equal(route.request().url(), 'https://github.com/voxloom-app/voxloom/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg');
    await route.fulfill({status:204,body:''});
    attempted();
  });
  const handoffPage = await handoffContext.newPage();
  let deadline;
  try {
    await handoffPage.goto(base+'/es/get-mac.html');
    await handoffPage.locator('#languages summary').click();
    await Promise.race([attempt, new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Handoff timer did not attempt download')), 5000); })]);
    assert.equal(new URL(handoffPage.url()).pathname, '/es/get-mac.html');
    await handoffPage.locator('#languages summary').click();
    assert.equal(await handoffPage.locator('#languages').evaluate(el=>el.open), false);
    receipts.push({name:'handoff picker stays usable after intercepted timer attempt'});
  } finally {clearTimeout(deadline); await handoffContext.close();}
  receipts.push(...await runChoiceTransitionQA(browser, base));
  receipts.push(...await runNewChoiceQA(browser, base));
  return receipts;
}

async function runNewChoiceQA(browser, base) {
  const receipts=[];
  const tags=['en','fr','es','de','it','pt-BR','ja','ko','zh-Hans','zh-Hant','hi','ar','bn','id','ur','pa-Guru','pa-Arab','ru','uk','pl','nl'];
  for (const tag of tags.slice(10)) for (const mode of ['nojs','js','blocked']) {
    const ctx=await browser.newContext({javaScriptEnabled:mode!=='nojs',reducedMotion:'reduce',viewport:{width:320,height:320}});
    await ctx.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    if (mode==='blocked') await ctx.addInitScript(()=>Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked');}}));
    const page=await ctx.newPage();
    try {
      await page.goto(base+'/fr/privacy.html?campaign=one#clip-h');
      const summary=page.locator('#languages summary');
      await summary.scrollIntoViewIfNeeded(); await summary.focus(); await page.keyboard.press('Enter');
      for (let index=0;index<=tags.indexOf(tag);index++) await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.lang),tag);
      const focus=await page.evaluate(()=>{
        const el=document.activeElement, range=document.createRange();range.selectNodeContents(el);
        return {box:el.getBoundingClientRect().toJSON(),text:range.getBoundingClientRect().toJSON(),panel:el.closest('nav').getBoundingClientRect().toJSON()};
      });
      for (const r of [focus.box,focus.text]) assert.ok(r.top>=focus.panel.top-1 && r.bottom<=focus.panel.bottom+1 && r.left>=-1 && r.right<=321,JSON.stringify(focus));
      await page.keyboard.press('Enter');
      await page.waitForURL(`${base}/${tag.toLowerCase()}/privacy.html${mode==='nojs'?'':'?campaign=one#clip-h'}`);
      if (mode!=='nojs') await page.waitForFunction(()=>document.documentElement.dataset.languageReady==='true');
      assert.equal(await page.locator('html').getAttribute('lang'),tag);
      assert.equal(await page.locator('html').getAttribute('dir'),['ar','ur','pa-Arab'].includes(tag)?'rtl':'ltr');
      if (mode==='js') {
        assert.equal(await page.evaluate(()=>localStorage.getItem('voxloom-language')),tag);
        await page.goto(base+'/'); await page.waitForURL(`${base}/${tag.toLowerCase()}/index.html`);
      }
      receipts.push({name:'new choice keyboard reachability, static navigation and persistence',tag,mode,focus});
    } finally {await ctx.close();}
  }
  return receipts;
}

export async function runChoiceTransitionQA(browser, base) {
  const receipts = [];
  const context = async (blocked = false) => {
    const ctx = await browser.newContext({reducedMotion:'reduce', viewport:{width:390,height:900}});
    await ctx.route('**/*', route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
    await ctx.addInitScript(blocked => {
      Object.defineProperty(navigator,'languages',{get:()=>['fr-FR']});
      if (blocked) Object.defineProperty(window,'localStorage',{get(){throw new Error('blocked');}});
    }, blocked);
    return ctx;
  };
  for (const initialHash of ['', '#fine-h']) {
    const ctx = await context(); const page = await ctx.newPage();
    try {
      await page.goto(base+'/fr/privacy.html?campaign=one'+initialHash);
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      await page.locator('a[href="#clip-h"]').first().click();
      await page.waitForURL('**#clip-h');
      await page.locator('#languages summary').click();
      await page.locator('#languages a[lang="en"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      const selected = new URL(page.url());
      assert.equal(selected.pathname,'/privacy.html');
      assert.equal(selected.searchParams.get('campaign'),'one');
      assert.equal(selected.hash,'#clip-h','selection must retain the live fragment, not the initial one');
      receipts.push({name:'live fragment after native section navigation',initialHash});
    } finally {await ctx.close();}
  }
  for (const language of ['en','ja']) {
    const ctx = await context(); const page = await ctx.newPage();
    try {
      await page.goto(base+'/fr/index.html');
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      await page.evaluate(() => localStorage.setItem('voxloom-language','fr'));
      await page.locator('#languages summary').click();
      const [tab] = await Promise.all([ctx.waitForEvent('page'), page.locator(`#languages a[lang="${language}"]`).click({button:'middle'})]);
      await tab.waitForLoadState();
      assert.equal(await page.evaluate(() => localStorage.getItem('voxloom-language')),language,'native middle-click is an explicit remembered choice');
      await page.goto(base+'/');
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      assert.equal(new URL(page.url()).pathname,language === 'en' ? '/' : '/ja/index.html');
      receipts.push({name:'middle-click choice persists',language});
    } finally {await ctx.close();}
  }
  for (const file of ['index.html','privacy.html']) {
    const ctx = await context(true); const page = await ctx.newPage();
    try {
      await page.goto(base+'/fr/'+file);
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      await page.locator('#languages summary').click();
      await page.locator('#languages a[lang="en"]').click();
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      await page.locator('.logo').click();
      await page.waitForFunction(() => document.documentElement.dataset.languageReady === 'true');
      assert.equal(await page.locator('html').getAttribute('lang'),'en','own home link must not reverse blocked-storage English choice');
      receipts.push({name:'blocked-storage English survives logo navigation',file});
    } finally {await ctx.close();}
  }
  return receipts;
}
