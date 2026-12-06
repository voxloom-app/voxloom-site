// Behavioral geometry regressions for the RTL practice field, privacy flow and release thread.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

const locales = ['en', 'ar', 'ur', 'pa-arab'];
const pathFor = (locale, file) => `/${locale === 'en' ? '' : locale + '/'}${file}`;

export async function runRTLLayoutQA(browser, base, output) {
  const checks = [], errors = [];
  async function record(page, name, actual, verify) {
    try {
      verify();
      checks.push({name, passed:true, actual});
    } catch (error) {
      checks.push({name, passed:false, error:error.message, actual});
      await page.screenshot({path:resolve(output, `rtl-failure-${checks.length}.png`)});
    }
    await writeFile(resolve(output, 'rtl-layout-qa.json'), JSON.stringify({checks, errors}, null, 2));
  }
  async function context(options) {
    const ctx = await browser.newContext({reducedMotion:'reduce', ...options});
    ctx.setDefaultTimeout(7000);
    await ctx.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.fulfill({status:204, body:''}));
    ctx.on('page', page => page.on('pageerror', error => errors.push(String(error))));
    return ctx;
  }
  for (const javaScriptEnabled of [true, false]) for (const width of [1440, 320]) {
    const ctx = await context({javaScriptEnabled, viewport:{width, height:960}});
    try {
      let page = await ctx.newPage();
      for (const locale of [...locales,'ru','uk','pl','nl']) for (const file of ['download.html', 'get-mac.html']) {
        // Retire each real-timer handoff before the next independent layout load.
        await page.close();
        page = await ctx.newPage();
        await page.goto(base + pathFor(locale, file));
        await page.evaluate(() => document.fonts.ready);
        await page.locator('.proof-field').scrollIntoViewIfNeeded();
        for (const filled of [false, true]) {
          await page.locator('#voice-proof').fill(filled ? 'Synthetic regression text 123' : '');
          const actual = await page.evaluate(() => {
            const textRects = element => {
              const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), rects = [];
              while (walker.nextNode()) {
                const text = walker.currentNode;
                if (!text.textContent.trim() || !text.parentElement.checkVisibility({checkVisibilityCSS:true})) continue;
                const range = document.createRange(); range.selectNodeContents(text);
                rects.push(...[...range.getClientRects()].filter(r => r.width && r.height).map(r => r.toJSON()));
              }
              return rects;
            };
            const label = document.querySelector('.proof-field label'), state = document.querySelector('.field-state');
            return {label:textRects(label), status:textRects(state), field:label.closest('.proof-field').getBoundingClientRect().toJSON(),
              emptyVisible:state.querySelector('span').checkVisibility(), filledVisible:state.querySelector('i').checkVisibility(),
              associated:label.control === document.querySelector('#voice-proof'), value:label.control.value};
          });
          await record(page, `R1 ${locale}/${file} ${width} ${javaScriptEnabled ? 'js' : 'nojs'} ${filled ? 'filled' : 'empty'}`, actual, () => {
            assert.ok(actual.label.length && actual.status.length, 'label and status must have visible glyph ranges');
            for (const a of actual.label) for (const b of actual.status) {
              assert.ok(Math.min(a.right,b.right)-Math.max(a.left,b.left)<=1 || Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)<=1,
                'visible practice label and status must not overlap');
            }
            for (const r of [...actual.label, ...actual.status]) assert.ok(r.left>=actual.field.left && r.right<=actual.field.right, 'heading text stays inside the field');
            assert.equal(actual.emptyVisible, !filled); assert.equal(actual.filledVisible, filled);
            assert.equal(actual.associated, true); assert.equal(actual.value, filled ? 'Synthetic regression text 123' : '');
          });
        }
        if (!javaScriptEnabled) await page.locator('.proof-field').screenshot({path:resolve(output, `rtl-practice-${locale}-${file}-${width}-nojs.png`)});
      }
    } finally { await ctx.close(); }
  }
  for (const reducedMotion of ['reduce', 'no-preference']) for (const width of [1440, 901, 900, 320]) {
    const ctx = await context({reducedMotion, viewport:{width, height:960}});
    try {
      const page = await ctx.newPage();
      for (const locale of locales) {
        await page.goto(base + pathFor(locale, 'privacy.html'));
        await page.evaluate(() => document.fonts.ready);
        await page.locator('.route-fold summary').click();
        const actual = await page.evaluate(() => {
          const nodes = [...document.querySelectorAll('.pm-flow > li')];
          // Use the browser-resolved clip path and transform, not a CSS substring oracle.
          const length = (value, size) => [...value.replace(/calc|[()\s]/g, '').matchAll(/([+-]?[\d.]+)(%|px)?/g)]
            .reduce((sum, [,n,unit]) => sum + Number(n) * (unit === '%' ? size / 100 : 1), 0);
          return nodes.map((el, index) => {
            const box = el.getBoundingClientRect().toJSON();
            if (!index) return {box};
            const css = getComputedStyle(el, '::before'), style = getComputedStyle(el);
            const w = parseFloat(css.width), h = parseFloat(css.height), matrix = new DOMMatrix(css.transform === 'none' ? undefined : css.transform);
            const points = css.clipPath.slice(8, -1).split(',').map(pair => {
              const [x,y] = pair.trim().split(/\s+(?![^(]*\))/);
              const p = new DOMPoint(length(x,w) - w/2, length(y,h) - h/2).matrixTransform(matrix);
              return {x:p.x+w/2, y:p.y+h/2};
            });
            const animation = el.getAnimations({subtree:true}).find(a => a.animationName === 'pm-sig');
            const signalStyle = getComputedStyle(el, '::after');
            const signal = {x:box.x + parseFloat(style.borderLeftWidth) + parseFloat(signalStyle.left) + parseFloat(signalStyle.width)/2,
              y:box.y + parseFloat(style.borderTopWidth) + parseFloat(signalStyle.top) + parseFloat(signalStyle.height)/2};
            let travel = null;
            if (animation) {
              animation.pause();
              const timing = animation.effect.getTiming();
              animation.currentTime = timing.delay + timing.duration * .75;
              const transform = getComputedStyle(el, '::after').transform;
              const m = new DOMMatrix(transform === 'none' ? undefined : transform);
              travel = {x:m.e, y:m.f};
            }
            const x = box.x + parseFloat(style.borderLeftWidth) + parseFloat(css.left);
            const y = box.y + parseFloat(style.borderTopWidth) + parseFloat(css.top);
            return {box, arrow:{left:x, right:x+w, top:y, bottom:y+h, width:w, height:h, points}, signal, travel};
          });
        });
        await record(page, `R2 ${locale} ${width} ${reducedMotion}`, actual, () => {
          assert.equal(actual.length, 5, 'all five semantic DOM nodes are measured');
          const vertical = width <= 900, sign = vertical || locale === 'en' ? 1 : -1;
          for (let i=1; i<actual.length; i++) {
            const prev = actual[i-1].box, {box,arrow,signal,travel} = actual[i];
            const axis = vertical ? 'y' : 'x', end = vertical ? arrow.height : arrow.width;
            const tip = sign === 1 ? Math.max(...arrow.points.map(p=>p[axis])) : Math.min(...arrow.points.map(p=>p[axis]));
            const tipPoints = arrow.points.filter(p=>Math.abs(p[axis]-tip)<.1);
            assert.equal(tipPoints.length, 1, 'one arrowhead tip must face the next semantic node');
            assert.ok(Math.abs(tip - (sign === 1 ? end : 0))<1, 'arrowhead faces semantic flow');
            if (vertical) {
              assert.ok(box.top>prev.bottom, 'narrow DOM flow runs downward');
              assert.ok(arrow.top>=prev.bottom-2 && arrow.bottom<=box.top+2, 'vertical connector joins its predecessor gap');
              assert.ok(arrow.left>=Math.max(prev.left,box.left) && arrow.right<=Math.min(prev.right,box.right), 'vertical connector lies within both nodes');
              assert.ok(Math.abs(signal.y-prev.bottom)<=2, 'vertical signal starts at the predecessor');
            } else {
              assert.ok(sign*(box.x-prev.x)>0, 'desktop node order follows document direction');
              const lo = Math.min(prev.right,box.right), hi = Math.max(prev.left,box.left);
              assert.ok(arrow.left>=lo-2 && arrow.right<=hi+2, 'desktop connector joins its actual predecessor gap');
              assert.ok(arrow.top>=Math.max(prev.top,box.top) && arrow.bottom<=Math.min(prev.bottom,box.bottom), 'desktop connector vertically joins both nodes');
              assert.ok(Math.abs(signal.x-(sign === 1 ? prev.right : prev.left))<=2, 'desktop signal starts at the predecessor');
            }
            if (reducedMotion === 'no-preference') {
              assert.ok(travel, 'signal animation is exercised');
              assert.ok(sign*travel[axis]>1, 'signal travels toward the next semantic node');
              assert.ok(Math.abs(travel[vertical ? 'x' : 'y'])<1, 'signal stays on the connector axis');
            } else assert.equal(travel, null, 'reduced motion has no traveling signal');
          }
        });
        if (reducedMotion === 'reduce' && [1440,320].includes(width)) {
          await page.locator('.pmap').screenshot({path:resolve(output, `rtl-map-${locale}-${width}.png`)});
        }
      }
    } finally { await ctx.close(); }
  }
  for (const width of [1440, 901, 900, 800, 759, 320]) {
    const ctx = await context({viewport:{width, height:960}});
    try {
      const page = await ctx.newPage();
      for (const locale of locales) {
        await page.goto(base + pathFor(locale, 'changelog.html'));
        await page.evaluate(() => document.fonts.ready);
        await page.locator('.thread').scrollIntoViewIfNeeded();
        const actual = await page.evaluate(() => {
          const pseudoBox = (el, pseudo) => {
            const box = el.getBoundingClientRect(), style = getComputedStyle(el), css = getComputedStyle(el, pseudo);
            const left = box.x + parseFloat(style.borderLeftWidth) + parseFloat(css.left), top = box.y + parseFloat(style.borderTopWidth) + parseFloat(css.top);
            return {left, right:left+parseFloat(css.width), centerX:left+parseFloat(css.width)/2, top, bottom:top+parseFloat(css.height)};
          };
          const thread = document.querySelector('.thread');
          return {lines:['::before','::after'].map(pseudo=>pseudoBox(thread,pseudo)), metas:[...document.querySelectorAll('.rel-meta')].map(el=>{
            const label = document.createRange(); label.selectNodeContents(el.querySelector('small'));
            return {dot:pseudoBox(el,'::before'), label:label.getBoundingClientRect().toJSON()};
          })};
        });
        await record(page, `R3 ${locale} ${width}`, actual, () => {
          assert.ok(actual.metas.length>1, 'measure every release marker, not just the latest');
          for (const {dot,label} of actual.metas) {
            for (const line of actual.lines) assert.ok(Math.abs(dot.centerX-line.centerX)<=1, 'every release dot aligns with both thread layers');
            assert.ok(dot.left>=0 && dot.right<=width, 'release markers stay on the page');
            assert.ok(Math.min(dot.right,label.right)-Math.max(dot.left,label.left)<=1 || Math.min(dot.bottom,label.bottom)-Math.max(dot.top,label.top)<=1,
              'metadata padding keeps release labels clear of markers');
          }
        });
        if ([1440,320].includes(width)) await page.locator('.rel.latest').screenshot({path:resolve(output, `rtl-thread-${locale}-${width}.png`)});
      }
    } finally { await ctx.close(); }
  }
  await writeFile(resolve(output, 'rtl-layout-qa.json'), JSON.stringify({completed:true, checks, errors, passed:checks.filter(check=>check.passed).length, failed:checks.filter(check=>!check.passed).length}, null, 2));
  assert.equal(checks.length, 128 + 32 + 24, 'complete practice-field, privacy-flow and release-thread matrices');
  assert.equal(new Set(checks.map(check=>check.name)).size, checks.length, 'unique regression cases');
  assert.equal(errors.length, 0, errors.join('\n'));
  assert.equal(checks.filter(check => !check.passed).length, 0, `See ${resolve(output, 'rtl-layout-qa.json')}`);
  return checks;
}
