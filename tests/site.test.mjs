import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { expectedDisabledBytes } from '../scripts/site-build.mjs';
import { stripMarkers } from '../scripts/i18n.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://voxloom.app';
const pages = ['index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html'];

for (const page of pages) {
  test(`${page}: metadata, local links and launch copy are valid`, () => {
    const html = readFileSync(resolve(root, page), 'utf8');
    assert.doesNotMatch(html, /PLACEHOLDER|download-pending/);
    const url = `${origin}/${page === 'index.html' ? '' : page}`;
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`));
    for (const imageTag of [
      `<meta property="og:image" content="${origin}/assets/og.png">`,
      `<meta name="twitter:image" content="${origin}/assets/og.png">`,
    ]) assert.ok(html.includes(imageTag));
    for (const [, ref] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const link = new URL(ref, `${origin}/${page}`);
      if (link.origin !== origin) continue;
      const target = resolve(root, `.${decodeURIComponent(link.pathname === '/' ? '/index.html' : link.pathname)}`);
      assert.ok(existsSync(target), `${page}: missing link target ${ref}`);
      if (link.hash) {
        const body = readFileSync(target, 'utf8');
        assert.ok(body.includes(`id="${link.hash.slice(1)}"`), `${page}: missing fragment ${ref}`);
      }
    }
  });
}

const repo = 'https://github.com/voxloom-app/voxloom';
const dmg = `${repo}/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.dmg`;
const sums = `${repo}/releases/download/v0.6.0/SHA256SUMS`;
const dmg050 = `${repo}/releases/download/v0.5.0/Voxloom_0.5.0_macos_universal.dmg`;
const sums050 = `${repo}/releases/download/v0.5.0/SHA256SUMS`;
const dmg040 = `${repo}/releases/download/v0.4.0/Voxloom_0.4.0_macos_universal.dmg`;
const sums040 = `${repo}/releases/download/v0.4.0/SHA256SUMS`;
const read = (page) => stripMarkers(readFileSync(resolve(root, page), 'utf8'));

test('download page is ready for v0.6.0 assets and install steps', () => {
  const html = read('download.html');
  for (const url of [sums, `${repo}/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.app.zip`, `${repo}/releases/tag/v0.6.0`, `${repo}/releases`, `${repo}/issues`]) {
    assert.ok(html.includes(`href="${url}"`), `missing ${url}`);
  }
  assert.match(html, /class="badge beta">Beta</);
  assert.match(html, /Work in progress/);
  assert.ok(html.includes('<a class="btn" href="get-mac.html">Download v0.6.0 (.dmg)</a>'));
  assert.match(html, /<code>Voxloom_0\.6\.0_macos_universal\.dmg<\/code>/);
  assert.match(html, /macOS 13\.1 \(Ventura\) or later/);
  assert.match(html, /drag <b>Voxloom<\/b> to Applications/);
  assert.match(html, /Privacy &amp; Security → Microphone/);
  assert.match(html, /Privacy &amp; Security → Accessibility/);
  assert.match(html, /guided setup/i);
  assert.match(html, /That&rsquo;s all it asks for/);
  assert.doesNotMatch(html, /No Input Monitoring|Input Monitoring · not needed/);
  assert.match(html, /Voxloom doesn&rsquo;t need Input Monitoring/);
  assert.doesNotMatch(html, /Privacy &amp; Security → Input Monitoring|record the key again/);
});

test('homepage download buttons and beta label use v0.6.0', () => {
  const html = read('index.html');
  // Hero button, closing button, the nav's Download pill and the floating dock.
  assert.equal(html.split('href="get-mac.html"').length - 1, 4);
  assert.equal(html.split('Download v0.6.0 for macOS').length - 1, 2);
  assert.match(html, /Beta v0\.6\.0/);
  assert.match(html, /class="badge beta">Beta</);
  assert.match(html, /expect rough edges/);
  assert.ok(html.includes(`href="${repo}/issues"`));
});

test('homepage presents the launch features without an upcoming-release teaser', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /next-h|In development|Next up/);
  assert.match(html, /dictionary[\s\S]*case[\s\S]*spacing/i);
  assert.ok(html.includes('href="changelog.html#v060-h"'));
  assert.match(html, /Local cleanup[\s\S]*[Ee]xperimental/);
  assert.match(html, /optional[\s\S]*punctuation[\s\S]*filler words/i);
  assert.match(html, /depending on your retention setting/);
  assert.doesNotMatch(html, /Nothing lost\.|Every result saved/);
});

test('delivery example distinguishes inserting an unsent draft from a copied fallback', () => {
  const example = read('index.html').match(/<figure class="delivery">[\s\S]*?<\/figure>/)?.[0];
  assert.ok(example, 'missing delivery example');
  assert.match(example, /Inserted[\s\S]*not sent/i);
  assert.match(example, /Copied[\s\S]*paste it yourself/i);
  assert.doesNotMatch(example, /clipboard fallback/i);
  assert.match(example, /illustration[\s\S]*no mic/i);
});

test('changelog carries the v0.2.0 release notes', () => {
  const html = read('changelog.html');
  assert.match(html, /Voxloom v0\.2\.0/);
  assert.ok(html.includes(`href="${repo}/pull/147"`));
  assert.ok(html.includes(`href="${repo}/releases/tag/v0.2.0"`));
  assert.doesNotMatch(html, /Edit before publishing/);
  assert.doesNotMatch(html, /BUS-\d+/);
  assert.doesNotMatch(html, /fix L4|\(not wired\)/i);
  assert.doesNotMatch(html, /<li>\s*(ci|test)\(/i);
});

test('install guide describes the v0.3 in-app cleanup download, not manual Import', () => {
  const html = read('download.html');
  const cleanup = html.match(/<section[^>]+aria-labelledby="cleanup-h"[\s\S]*?<\/section>/)?.[0];
  assert.ok(cleanup, 'missing optional cleanup setup');
  assert.match(cleanup, /[Ee]xperimental/);
  assert.match(cleanup, /Qwen3 0\.6B/);
  assert.match(cleanup, /Q4_K_M/);
  assert.match(cleanup, /397 MB/);
  assert.match(cleanup, /Download \(397 MB\)/);
  assert.match(cleanup, /Cancel/);
  assert.doesNotMatch(cleanup, /Import model|v0\.2|upcoming|in development/i);
  assert.match(cleanup, /Clean up transcripts locally/);
  assert.match(cleanup, /not required for dictation/);
  assert.match(cleanup, /Qwen3 4B/);
  assert.match(cleanup, /2\.5 GB/);
  assert.match(cleanup, /off by default/);
  assert.match(cleanup, /Mac only/);
  assert.match(cleanup, /about 4 GB of memory/);
  assert.match(cleanup, /first cleanup after launch takes longer/);
  assert.match(cleanup, /still uses the Qwen3 0\.6B model unless you turn this on/);
});

test('v0.6 release notes cover merged changes and sit above v0.5', () => {
  const html = read('changelog.html');
  const launch = html.match(/<section[^>]+aria-labelledby="v060-h"[\s\S]*?<\/section>/)?.[0];
  assert.ok(launch, 'missing v0.6 release notes');
  assert.match(launch, /Voxloom v0\.6\.0/);
  for (const number of [198, 199, 200, 202, 204, 205, 206, 209]) {
    assert.ok(launch.includes(`href="${repo}/pull/${number}"`), `missing #${number}`);
  }
  assert.match(launch, /2026-12-01 · BETA/);
  assert.match(launch, /signed with a Developer ID and notarized by Apple/);
  assert.match(launch, /encrypts your history on this computer/);
  assert.match(launch, /Keychain item/);
  assert.match(launch, /Settings and your dictionary words are not encrypted/);
  assert.match(launch, /encrypted the next time it&rsquo;s saved/);
  assert.doesNotMatch(launch, /Linux/);
  assert.match(launch, /Clipboard fallback setting is gone/);
  for (const url of [dmg, `${repo}/releases/download/v0.6.0/Voxloom_0.6.0_macos_universal.app.zip`, sums, `${repo}/releases/tag/v0.6.0`, `${repo}/compare/v0.5.0...v0.6.0`]) {
    assert.ok(launch.includes(`href="${url}"`), `missing ${url}`);
  }
  assert.ok(html.indexOf('id="v060-h"') < html.indexOf('id="v050-h"'));
});

test('v0.5 release notes cover merged changes and sit above v0.4', () => {
  const html = read('changelog.html');
  const launch = html.match(/<section[^>]+aria-labelledby="v050-h"[\s\S]*?<\/section>/)?.[0];
  assert.ok(launch, 'missing v0.5 release notes');
  assert.match(launch, /Voxloom v0\.5\.0/);
  for (const number of [167, 168, 169, 170, 172, 173, 174, 179, 180, 181, 183, 195]) {
    assert.ok(launch.includes(`href="${repo}/pull/${number}"`), `missing #${number}`);
  }
  assert.doesNotMatch(launch, /\/pull\/19[34]"/, 'deferred PRs must not be advertised');
  assert.match(launch, /2026-11-19 · BETA/);
  assert.match(launch, /Guided setup/);
  assert.match(launch, /no longer needs Input Monitoring/);
  for (const url of [dmg050, sums050, `${repo}/releases/tag/v0.5.0`, `${repo}/compare/v0.4.0...v0.5.0`]) {
    assert.ok(launch.includes(`href="${url}"`), `missing ${url}`);
  }
});

test('privacy page describes the shared paste route', () => {
  const html = read('privacy.html');
  const card = html.match(/<section class="card"><small>CLIPBOARD<\/small>[\s\S]*?<\/section>/)?.[0];
  assert.ok(card, 'missing clipboard card');
  assert.doesNotMatch(card, /Turn Clipboard fallback off|on by default|Clipboard fallback is on/);
  assert.match(card, /no setting to keep it off the clipboard/);
  assert.match(card, /about 1\.5 seconds/);
  assert.match(card, /restores your previous clipboard/);
  assert.match(card, /aren&rsquo;t marked secure/);
  assert.match(card, /advisory/);
  assert.match(card, /On the paste route only/);
  assert.match(card, /ordinary clipboard write with no markers/);
  assert.match(card, /may sync to your other devices through Universal Clipboard/);
  assert.doesNotMatch(html, /pm-switch|cf-off|Flip Clipboard fallback|Turn Clipboard fallback off/);
  assert.match(html, /<dt>Clipboard<\/dt>/);
  assert.doesNotMatch(html, /Clipboard \(default\)/);
});

test('v0.4 release notes cover merged changes and sit above v0.3', () => {
  const html = read('changelog.html');
  const launch = html.match(/<section[^>]+aria-labelledby="v040-h"[\s\S]*?<\/section>/)?.[0];
  assert.ok(launch, 'missing v0.4 release notes');
  assert.match(launch, /Voxloom v0\.4\.0/);
  for (const number of [155, 156, 157, 160, 165]) {
    assert.ok(launch.includes(`href="${repo}/pull/${number}"`), `missing #${number}`);
  }
  assert.match(launch, /2026-11-07 · BETA/);
  for (const url of [dmg040, sums040, `${repo}/releases/tag/v0.4.0`, `${repo}/compare/v0.3.0...v0.4.0`]) {
    assert.ok(launch.includes(`href="${url}"`), `missing ${url}`);
  }
  assert.ok(html.indexOf('id="v050-h"') < html.indexOf('id="v040-h"'));
  assert.ok(html.indexOf('id="v040-h"') < html.indexOf('id="v030-h"'));
  assert.ok(html.indexOf('id="v060-h"') < html.indexOf('id="v050-h"'));
  for (const page of ['index.html', 'download.html']) {
    assert.doesNotMatch(read(page), /v0\.4\.0|Voxloom_0\.4/, page);
  }
});

test('v0.3 launch notes cover merged changes and preserve historical v0.2 downloads', () => {
  const html = read('changelog.html');
  const launch = html.match(/<section[^>]+aria-labelledby="v030-h"[\s\S]*?<\/section>/)?.[0];
  assert.ok(launch, 'missing v0.3 release notes');
  assert.match(launch, /Voxloom v0\.3\.0/);
  for (const number of [148, 149, 151, 152, 154]) {
    assert.ok(launch.includes(`href="${repo}/pull/${number}"`), `missing #${number}`);
  }
  assert.doesNotMatch(launch, /UNRELEASED|IN DEVELOPMENT|What&rsquo;s coming|\/pull\/155"/);
  assert.match(launch, /2026-11-04 · BETA/);
  assert.match(launch, /signed with a Developer ID and notarized by Apple/);
  assert.match(read('download.html'), /signed with a Developer ID and notarized by Apple/);
  for (const url of [`${repo}/releases/download/v0.3.0/Voxloom_0.3.0_macos_universal.dmg`, `${repo}/releases/download/v0.3.0/SHA256SUMS`, `${repo}/releases/tag/v0.3.0`, `${repo}/compare/v0.2.0...v0.3.0`]) {
    assert.ok(launch.includes(`href="${url}"`), `missing ${url}`);
  }
  assert.ok(html.indexOf('id="v030-h"') < html.indexOf('id="v020-h"'));
  assert.ok(html.includes(`href="${repo}/releases/download/v0.2.0/Voxloom_0.2.0_macos_universal.dmg"`));
  assert.ok(html.includes(`href="${repo}/releases/download/v0.2.0/SHA256SUMS"`));
  for (const page of ['index.html', 'download.html', 'privacy.html']) {
    assert.doesNotMatch(read(page), /v0\.2|Voxloom_0\.2|upcoming|in development|next up/i, page);
  }
});

test('privacy covers both local models, encrypted history and temporary clipboard use', () => {
  const html = read('privacy.html');
  assert.doesNotMatch(html, /the only download is a Whisper model|The one download: models/);
  assert.match(html, /Qwen3 0\.6B/);
  assert.match(html, /unsloth\/Qwen3-0\.6B-GGUF/);
  assert.match(html, /Qwen3 4B/);
  assert.match(html, /unsloth\/Qwen3-4B-Instruct-2507-GGUF/);
  assert.match(html, /off by default/);
  assert.match(html, /Mac only/);
  assert.match(html, /SHA-256/);
  assert.doesNotMatch(html, /upcoming|import it/i);
  assert.match(html, /raw and final transcript/);
  assert.match(html, /encrypts your history on this computer/);
  assert.match(html, /Keychain item/);
  assert.match(html, /Settings and your dictionary words are not encrypted/);
  assert.match(html, /Older unencrypted history still opens/);
  assert.doesNotMatch(html, /Linux|saved as unencrypted JSON/);
  assert.match(html, /retention never deletes/);
  assert.match(html, /clipboard managers/);
  assert.ok(html.includes(`href="${repo}/blob/main/PRIVACY.md"`));
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    assert.ok(html.includes(`<meta ${tag} content="How Voxloom handles your data: transcription and optional cleanup run on your Mac, model downloads are user-started, and history stays local.">`));
  }
});

test('no stale pre-release copy remains', () => {
  for (const page of pages) {
    assert.doesNotMatch(read(page), /coming soon|without extra steps|No public (download|release)|not yet available|Once a public build|first signed release/i, page);
  }
});

test('build publishes only the website, never local tokens, docs or scripts', () => {
  const env = { ...process.env };
  delete env.VOXLOOM_ANALYTICS;
  const result = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: root, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  const sourceFiles = [
    'language-preference.js',
    ...pages, 'base.css', 'home.css', 'install.css', 'trust.css', 'privacy.css', 'changelog.css', 'assets/mic-engraving.svg', 'favicon.ico', 'favicon.svg',
    'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
    'manifest.webmanifest', 'assets/og.png',
  ];
  const prefixes = ['fr', 'es', 'de', 'it', 'pt-br', 'ja', 'ko', 'zh-hans', 'zh-hant', 'hi', 'ar', 'bn', 'id', 'ur', 'pa-guru', 'pa-arab', 'ru', 'uk', 'pl', 'nl'];
  const expected = [...sourceFiles, ...prefixes.flatMap((l) => pages.map((p) => `${l}/${p}`)), 'sitemap.xml', 'robots.txt'].sort();
  const actual = readdirSync(resolve(root, 'public'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => resolve(entry.parentPath, entry.name).slice(resolve(root, 'public').length + 1))
    .sort();
  assert.deepEqual(actual, expected);
  assert.equal(actual.length, 122);
  for (const file of sourceFiles) {
    const built = readFileSync(resolve(root, 'public', file));
    assert.deepEqual(built, expectedDisabledBytes(root, file), `${file} disabled build must match source with the analytics marker stripped`);
  }
});

test('favicon retains the app brand colors after migration', () => {
  const svg = readFileSync(resolve(root, 'favicon.svg'), 'utf8');
  for (const color of ['#3cf0ff', '#b6ff3c']) assert.ok(svg.includes(color));
  for (const color of ['#4cf4ff', '#c4ff5a']) assert.ok(!svg.includes(color));
  assert.match(svg, /viewBox="72 72 880 880"/);
  assert.match(svg, /x="72" y="72" width="880" height="880"/);
});

test('no file still points at the old Vercel subdomain or previous GitHub owner', () => {
  const skip = new Set(['.git', 'node_modules', 'public']);
  const oldDomain = ['voxloom', 'vercel', 'app'].join('.');
  const previousOwner = ['KyleMyers', '001'].join('');
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (skip.has(entry.name)) return [];
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
  for (const file of walk(root)) {
    if (!/\.(html|css|mjs|js|json|md|sh|txt|xml)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes(oldDomain), `${file} still mentions the old domain`);
    assert.ok(!text.toLowerCase().includes(previousOwner.toLowerCase()), `${file} still mentions the previous GitHub owner`);
  }
});
