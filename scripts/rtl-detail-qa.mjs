import assert from 'node:assert/strict';

// Check rendered glyph order, not textContent: bidi can change one without the other.
function glyphsLeftToRight(element, expected) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const glyphs = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (let i = 0; i < node.length; i++) {
      const range = new Range();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const {x, y} = range.getBoundingClientRect();
      glyphs.push({char: node.data[i], x, y});
    }
  }
  const start = element.textContent.indexOf(expected);
  if (start < 0) return null;
  return glyphs.slice(start, start + expected.length).sort((a, b) => a.y - b.y || a.x - b.x).map(g => g.char).join('');
}

function contrastRatio(label) {
  const luminance = rgb => {
    const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(Number).map(c => c / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ink = luminance(getComputedStyle(label.firstElementChild || label).color);
  const paper = luminance(getComputedStyle(label.closest('.privacy-paper')).backgroundColor);
  return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
}

function permissionClicks(pointer) {
  const animation = pointer.getAnimations().find(a => a.animationName === 'rl-pointer');
  const {duration, delay} = animation.effect.getTiming();
  animation.pause();
  return [0.065, 0.12].map((fraction, i) => {
    animation.currentTime = delay + duration * (1 + fraction);
    const cursor = pointer.getBoundingClientRect();
    const toggle = pointer.closest('.art').querySelectorAll('.sw')[i].getBoundingClientRect();
    return cursor.left >= toggle.left && cursor.right <= toggle.right &&
      cursor.top >= toggle.top && cursor.top <= toggle.bottom;
  });
}

export async function checkRTLDetails(load, check) {
  for (const locale of ['', 'ar', 'ur', 'pa-arab']) {
    const prefix = locale || 'en';
    let page = await load(locale, 'changelog.html');
    const modelNote = '.rel-body li:has(a[href$="/pull/160"])';
    for (const [selector, expected] of [
      ['.rel-compat', 'macOS 13.1+'], ['a[href$="/pull/205"]', '#205'],
      [modelNote, 'Parakeet v2'], [modelNote, 'v3'],
    ]) {
      const visual = await page.locator(selector).first().evaluate(glyphsLeftToRight, expected);
      await check(page, `${prefix} visual order: ${expected}`, visual, () => assert.equal(visual, expected));
    }
    page = await load(locale, 'privacy.html');
    await page.emulateMedia({colorScheme:'light'});
    const contrast = await page.locator('.paste-brief .receipt-kicker').evaluate(contrastRatio);
    await check(page, `${prefix} delivery label contrast`, contrast, () => assert.ok(contrast >= 4.5));
    page = await load(locale, 'download.html');
    const model = 'Qwen3 0.6B Q4_K_M';
    const visual = await page.locator('.reference-body ol li').first().evaluate(glyphsLeftToRight, model);
    await check(page, `${prefix} visual order: ${model}`, visual, () => assert.equal(visual, model));
    const field = page.locator('#voice-proof');
    for (const [text, forward] of [['Testing, one two.', 'ArrowRight'], ['اختبار.', 'ArrowLeft']]) {
      await field.fill(text);
      await field.evaluate(el => el.setSelectionRange(el.value.length - 1, el.value.length - 1));
      await field.press(forward);
      const caret = await field.evaluate(el => el.selectionStart);
      await check(page, `${prefix} ${forward} crosses the practice sentence's final period`, caret,
        () => assert.equal(caret, text.length));
    }
    await page.emulateMedia({reducedMotion:'no-preference'});
    const hits = await page.locator('.a-perm .pointer').evaluate(permissionClicks);
    await check(page, `${prefix} illustrated permission clicks`, hits, () => assert.deepEqual(hits, [true, true]));
  }
}
