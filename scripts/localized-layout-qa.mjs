import assert from 'node:assert/strict';

// Clipping inside a component doesn't necessarily increase document.scrollWidth.
// Compare the painted text (or a control's border) with the column it belongs in.
async function checkFit(page, check, name, selector, owner, border = false) {
  const bounds = await page.locator(selector).evaluateAll((elements, {owner, border}) => elements.map(el => {
    const {left, right} = el.closest(owner).getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = border ? el.getClientRects() : range.getClientRects();
    return {text:el.textContent.trim(), left, right, lines:[...rects].filter(r => r.width).map(r => [r.left, r.right])};
  }), {owner, border});
  await check(page, name, bounds, () => {
    assert.ok(bounds.length, `missing ${selector}`);
    for (const {text, left, right, lines} of bounds) {
      assert.ok(lines.length, `missing layout for ${text}`);
      for (const [start, end] of lines) assert.ok(start >= left - 1 && end <= right + 1, `${text} escapes ${owner}`);
    }
  });
}

export async function checkLocalizedLayout(load, check, locale) {
  for (const width of [1440, 901, 900, 320]) {
    const page = await load(locale.prefix, 'privacy.html', width);
    await page.locator('#store-h').evaluate(el => el.scrollIntoView({behavior:'instant', block:'center'}));
    await checkFit(page, check, `Privacy index ${locale.tag} at ${width}px`, '#fine-h', '.fine-index');
  }
  if (!['ru','uk','pl','nl'].includes(locale.tag)) return;
  for (const width of [760, 901]) {
    let page = await load(locale.prefix, 'privacy.html', width);
    await checkFit(page, check, `Receipt headline ${locale.tag} at ${width}px`, '.receipt-intro h1', '.receipt-intro');
    await page.locator('.route-fold summary').click();
    await checkFit(page, check, `Data map tiles ${locale.tag} at ${width}px`, '.pm-flow li', '.pm-node');
    page = await load(locale.prefix, 'download.html', width);
    await checkFit(page, check, `Permission terms ${locale.tag} at ${width}px`, '.permission-list dt', 'dt');
  }
  for (const width of [320, 360, 390]) {
    let page = await load(locale.prefix, 'changelog.html', width);
    await checkFit(page, check, `Latest release badge ${locale.tag} at ${width}px`, '.dv-new', '.dv-nodes label', true);
    page = await load(locale.prefix, 'index.html', width);
    await checkFit(page, check, `Homepage pitch ${locale.tag} at ${width}px`, '.pitch strong', '.pitch');
    await page.emulateMedia({reducedMotion:'no-preference'});
    // Freeze the looping Mail scene in its fully visible slot, not during its fade.
    await page.locator('.ll-mail').evaluate(el => {
      const scene = el.getAnimations().find(animation => animation.animationName === 'll-scene');
      scene.pause();
      scene.currentTime = scene.effect.getTiming().delay + 1000;
    });
    await checkFit(page, check, `Mail Send button ${locale.tag} at ${width}px`, '.ll-mail .ll-btn', '.ll-win', true);
  }
}
