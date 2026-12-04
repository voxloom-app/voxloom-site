import assert from 'node:assert/strict';
import test from 'node:test';
const runtime = await import('../language-preference.js').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});

test('browser preferences resolve only supported locales, exact before fallback, preserving Chinese scripts', () => {
  assert.equal(typeof runtime.resolveLanguage, 'function', 'locale resolver must exist');
  for (const [input, expected] of [
    ['en-US','en'], ['fr-FR','fr'], ['fr-CA','fr'], ['pt-PT','pt-BR'], ['pt-BR','pt-BR'], ['PT-br','pt-BR'],
    ['ja-JP','ja'], ['ko-KR','ko'], ['es-MX','es'], ['de-DE','de'], ['it-IT','it'],
    ['zh-Hans','zh-Hans'], ['zh-Hant','zh-Hant'], ['zh-CN','zh-Hans'], ['zh-SG','zh-Hans'],
    ['zh-TW','zh-Hant'], ['zh-HK','zh-Hant'], ['zh-MO','zh-Hant'], ['zh','zh-Hans'],
    ['zh-Hans-TW','zh-Hans'], ['zh-Hant-CN','zh-Hant'], ['zh-Latn-CN',null],
    ['xx-YY',null], ['https://evil.test',null], ['__proto__',null], ['',null], [null,null], [42,null],
  ]) assert.equal(runtime.resolveLanguage(input), expected, String(input));
});

test('only unprefixed home detects, explicit English signal beats saved/browser, destinations stay allowlisted', () => {
  assert.equal(typeof runtime.initialDestination, 'function', 'initial navigation resolver must exist');
  const target = (path, saved = null, languages = ['fr-FR']) => runtime.initialDestination(new URL(path, 'https://voxloom.app'), saved, languages);
  assert.equal(target('/'), '/fr/index.html');
  assert.equal(target('/index.html?campaign=one#main'), '/fr/index.html?campaign=one#main');
  assert.equal(target('/', 'en'), null);
  assert.equal(target('/', 'ja'), '/ja/index.html');
  assert.equal(target('/?lang=en', 'fr'), null);
  assert.equal(target('/?lang=ja', 'fr'), '/fr/index.html?lang=ja', 'only English is a URL override');
  for (const value of ['garbage', 'pt-PT', '__proto__', 'https://evil.test', 'zz-Future']) assert.equal(target('/', value), '/fr/index.html');
  assert.equal(target('/?lang=https://evil.test'), '/fr/index.html?lang=https://evil.test');
  assert.equal(target('/', null, ['xx-YY', 'zh-Latn', 'fr-CA']), '/fr/index.html');
  assert.equal(target('/', null, ['xx-YY']), null);
  for (const path of ['/download.html','/get-mac.html','/privacy.html','/changelog.html','/ja/privacy.html','/fr/index.html','/fr/','/unknown']) assert.equal(target(path, 'ko'), null, path);
});
