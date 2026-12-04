import { readFileSync } from 'node:fs';
import { safeOutput } from './output-path.mjs';
import { copyFile, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { locales, extractMessages, loadCatalogs } from './i18n.mjs';
import { analyticsCard, copy } from './site-copy.mjs';
import { renderPage, sitemap, robots } from './localized-pages.mjs';

export const pages = ['index.html', 'download.html', 'get-mac.html', 'privacy.html', 'changelog.html'];
export const files = [
  'language-preference.js',
  ...pages, 'base.css', 'home.css', 'install.css', 'trust.css', 'privacy.css', 'changelog.css', 'assets/mic-engraving.svg', 'favicon.ico', 'favicon.svg',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
  'manifest.webmanifest', 'assets/og.png',
];
export const cardMark = '<!--voxloom-analytics-card-->';
export const dateBefore = 'Last updated: December 1, 2026.';
export const dateAfter = 'Last updated: December 1, 2026.';
export const cardMarkPattern = /^[ \t]*<!--voxloom-analytics-card-->\n?/m;

export function expectedDisabledBytes(root, file) {
  const source = readFileSync(resolve(root, file));
  if (!pages.includes(file)) return source;
  return Buffer.from(renderPage(source.toString('utf8').replace(cardMarkPattern, ''), file, locales[0]));
}

export const analyticsSnippet = `<script>
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
</script>
<script defer src="/_vercel/insights/script.js"></script>
`;

export function resolveAnalyticsFlag(raw) {
  if (raw === undefined || raw === '') return false;
  if (raw === '1') return true;
  throw new Error("VOXLOOM_ANALYTICS must be exactly '1' to enable, or unset or empty to disable.");
}

export async function assertSourceReady(root) {
  for (const file of files) {
    await access(resolve(root, file));
  }
  const html = {};
  for (const page of pages) {
    html[page] = await readFile(resolve(root, page), 'utf8');
    if (!html[page].includes('</body>')) {
      throw new Error(`${page} is missing a closing body tag; cannot inject analytics.`);
    }
  }
  if (!html['privacy.html'].includes(cardMark)) {
    throw new Error('privacy.html is missing the <!--voxloom-analytics-card--> marker.');
  }
  return html;
}

export function applyAnalytics(html, enabled) {
  let privacy = html['privacy.html'];
  if (!cardMarkPattern.test(privacy)) {
    throw new Error('privacy.html is missing the <!--voxloom-analytics-card--> marker.');
  }
  privacy = privacy.replace(cardMarkPattern, enabled ? analyticsCard : '');
  if (privacy.includes(cardMark)) {
    throw new Error('privacy.html still contains the analytics card marker after replacement.');
  }
  if (enabled) {
    if (!privacy.includes(dateBefore)) {
      throw new Error(`privacy.html is missing "${dateBefore}" so the built date cannot be updated.`);
    }
    privacy = privacy.replace(dateBefore, dateAfter);
  }
  const built = { ...html, 'privacy.html': privacy };
  if (enabled) {
    for (const page of pages) {
      built[page] = built[page].replace('</body>', `${analyticsSnippet}</body>`);
    }
  }
  return built;
}

export function messagesFor(source) {
  return [...new Set([...Object.values(source), analyticsCard, ...Object.values(copy)].flatMap(extractMessages))];
}

export async function renderSite({ root, flag: rawFlag }) {
  const enabled = resolveAnalyticsFlag(rawFlag);
  const source = await assertSourceReady(root);
  const english = applyAnalytics(source, enabled);
  const catalogs = loadCatalogs(root, messagesFor(source));
  const built = {};
  for (const locale of locales) for (const page of pages) {
    built[locale.prefix ? `${locale.prefix}/${page}` : page] = renderPage(english[page], page, locale, catalogs[locale.tag]);
  }
  built['sitemap.xml'] = sitemap(pages);
  built['robots.txt'] = robots;
  return built;
}

export const outputFiles = () => [...files, ...locales.slice(1).flatMap(({ prefix }) => pages.map((p) => `${prefix}/${p}`)), 'sitemap.xml', 'robots.txt'];

export async function buildSite({ root, output, flag: rawFlag }) {
  output = safeOutput(root, output);
  const built = await renderSite({ root, flag: rawFlag });
  await rm(output, { recursive: true, force: true });
  for (const file of outputFiles()) {
    const destination = resolve(output, file);
    await mkdir(dirname(destination), { recursive: true });
    if (Object.hasOwn(built, file)) {
      await writeFile(destination, built[file]);
    } else {
      await copyFile(resolve(root, file), destination);
    }
  }
  console.log(`Built ${outputFiles().length} static files.`);
}
