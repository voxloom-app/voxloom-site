import assert from 'node:assert/strict';
import { resolve } from 'node:path';

export async function pickerGeometry(page, width) {
  const summary = page.locator('#languages summary');
  await summary.scrollIntoViewIfNeeded();
  assert.ok(await summary.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), 'footer control must be pointer reachable, including below the homepage download dock');
  await summary.click();
  const geometry = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect().toJSON();
    const panel = document.querySelector('.language-panel');
    return { panel: box(panel), summary: box(document.querySelector('#languages summary')), options: [...panel.querySelectorAll('a')].map(a => {
      const range = document.createRange(); range.selectNodeContents(a);
      return { box: box(a), text: range.getBoundingClientRect().toJSON() };
    }), height: innerHeight, width: innerWidth };
  });
  assert.equal(geometry.options.length, 10);
  for (const r of [geometry.panel, ...geometry.options.flatMap(o => [o.box, o.text])]) {
    assert.ok(r.left >= -1 && r.right <= width + 1 && r.top >= -1 && r.bottom <= geometry.height + 1, JSON.stringify(geometry));
    assert.ok(r.left >= geometry.panel.left - 1 && r.right <= geometry.panel.right + 1 || r === geometry.panel);
    assert.ok(r.top >= geometry.panel.top - 1 && r.bottom <= geometry.panel.bottom + 1);
  }
  assert.ok(geometry.panel.bottom <= geometry.summary.top, 'panel opens above footer control');
  if (width <= 600) for (const {box} of geometry.options) assert.ok(box.height >= 44 && box.width >= 44);
  await summary.click();
  return geometry;
}

export async function runPickerQA(browser, base, output) {
  const receipts = [];
  for (const javaScriptEnabled of [false, true]) for (const width of [1440, 390, 320]) for (const file of ['privacy.html','index.html']) for (const locale of ['fr','en']) {
    const context = await browser.newContext({ javaScriptEnabled, reducedMotion: 'reduce', viewport: {width, height: 900} });
    await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
    const page = await context.newPage();
    try {
      await page.goto(base + '/' + (locale === 'en' ? '' : 'fr/') + file);
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('.nav .language-link, .nav [hreflang], .nav [href="#languages"]').count(), 0, 'no header language UI');
      assert.equal(await page.locator('#languages').evaluate(el => el.tagName), 'DETAILS');
      assert.equal(await page.locator('#languages').getAttribute('open'), null);
      assert.equal(await page.locator('#languages a:visible').count(), 0, 'closed control is compact');
      assert.equal(await page.locator('#languages summary').innerText(), locale === 'en' ? 'English' : 'Français');
      const geometry = await pickerGeometry(page, width);
      await page.locator('#languages summary').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#languages').evaluate(el => el.open), true);
      assert.equal(await page.locator('#languages a[aria-current]').getAttribute('lang'), locale);
      assert.equal(await page.locator('#languages .language-check').count(), 1);
      await page.screenshot({path:resolve(output, `picker-${locale}-${file}-${width}-${javaScriptEnabled ? 'js' : 'nojs'}.png`)});
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.lang), 'en');
      await page.locator('#languages a[lang="ja"]').click();
      await page.waitForURL('**/ja/' + file);
      receipts.push({width, file, locale, javaScriptEnabled, geometry, pointerPagePreservation:true, keyboard:true});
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
