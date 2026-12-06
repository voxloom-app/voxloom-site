import assert from 'node:assert/strict';
import test from 'node:test';
import { locales } from '../scripts/i18n.mjs';
import { resolveLanguage, initialDestination } from '../language-preference.js';

// Acceptance data intentionally independent of the production registry.
export const additions = [
  ['hi', 'hi', 'हिन्दी', 'ltr'], ['ar', 'ar', 'العربية', 'rtl'],
  ['bn', 'bn', 'বাংলা', 'ltr'], ['id', 'id', 'Bahasa Indonesia', 'ltr'],
  ['ur', 'ur', 'اردو', 'rtl'], ['pa-Guru', 'pa-guru', 'ਪੰਜਾਬੀ (ਗੁਰਮੁਖੀ)', 'ltr'],
  ['pa-Arab', 'pa-arab', 'پنجابی (شاہ مکھی)', 'rtl'],
];

test('the original locales and URLs are retained alongside the two explicit expansion batches', () => {
  assert.deepEqual(locales.map(l => [l.tag,l.prefix]), [
    ['en',''], ['fr','fr'], ['es','es'], ['de','de'], ['it','it'], ['pt-BR','pt-br'],
    ['ja','ja'], ['ko','ko'], ['zh-Hans','zh-hans'], ['zh-Hant','zh-hant'],
    ...additions.map(([tag,prefix]) => [tag,prefix]),
    ['ru','ru'], ['uk','uk'], ['pl','pl'], ['nl','nl'],
  ]);
  for (const [tag,prefix,name,dir] of additions) assert.deepEqual(locales.find(l => l.tag === tag), {tag,prefix,name,dir});
});

test('new browser preferences retain writing systems including Punjabi regional inference', () => {
  for (const [value,expected] of [
    ['hi-IN','hi'], ['hi-Deva','hi'], ['ar-EG','ar'], ['ar-Arab','ar'],
    ['bn-BD','bn'], ['bn-Beng-IN','bn'], ['id-ID','id'], ['id-Latn','id'], ['ur-PK','ur'], ['ur-Arab-IN','ur'],
    ['pa','pa-Guru'], ['pa-IN','pa-Guru'], ['pa-PK','pa-Arab'], ['PA-arab','pa-Arab'],
    ['pa-Guru-PK','pa-Guru'], ['pa-Arab-IN','pa-Arab'], ['pa-PK-u-nu-arab','pa-Arab'],
    ['pa-Latn',null], ['pa-Deva-IN',null], ['hi-Latn',null], ['bn-Latn',null],
    ['ar-Latn',null], ['ur-Latn',null], ['id-Arab',null],
    ['pt-PT','pt-BR'], ['zh-Hant-CN','zh-Hant'], ['zh-Latn',null],
  ]) assert.equal(resolveLanguage(value), expected, value);
});

test('new saved/manual tags win only on initial English home; unsupported scripts skip in order', () => {
  const target = (path,saved,languages) => initialDestination(new URL(path,'https://voxloom.app'),saved,languages);
  for (const [tag,prefix] of additions) {
    assert.equal(target('/?campaign=one#main',tag,['fr-FR']),`/${prefix}/index.html?campaign=one#main`);
    assert.equal(target('/?lang=en',tag,['fr-FR']),null);
    assert.equal(target(`/${prefix}/privacy.html`,'en',['fr-FR']),null);
    assert.equal(target(`/${prefix}/index.html`,'en',['fr-FR']),null);
  }
  assert.equal(target('/',null,['hi-Latn','pa-Latn','pa-PK']),'/pa-arab/index.html');
  assert.equal(target('/','pa-PK',['bn-BD']),'/bn/index.html','saved tags must remain exact supported choices');
});
