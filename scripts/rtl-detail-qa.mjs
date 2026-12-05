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
      glyphs.push({char: node.data[i], x: range.getBoundingClientRect().x});
    }
  }
  const start = element.textContent.indexOf(expected);
  if (start < 0) return null;
  return glyphs.slice(start, start + expected.length).sort((a, b) => a.x - b.x).map(g => g.char).join('');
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
    for (const [selector, expected] of [['.rel-compat', 'macOS 13.1+'], ['a[href$="/pull/205"]', '#205']]) {
      const visual = await page.locator(selector).first().evaluate(glyphsLeftToRight, expected);
      await check(page, `${prefix} visual order: ${expected}`, visual, () => assert.equal(visual, expected));
    }
    page = await load(locale, 'privacy.html');
    await page.emulateMedia({colorScheme:'light'});
    const contrast = await page.locator('.paste-brief .receipt-kicker').evaluate(contrastRatio);
    await check(page, `${prefix} delivery label contrast`, contrast, () => assert.ok(contrast >= 4.5));
    page = await load(locale, 'download.html');
    await page.emulateMedia({reducedMotion:'no-preference'});
    const hits = await page.locator('.a-perm .pointer').evaluate(permissionClicks);
    await check(page, `${prefix} illustrated permission clicks`, hits, () => assert.deepEqual(hits, [true, true]));
  }
}
