import { locales, translateHtml, stripMarkers, escapeHtml, decode, graphemes, parseHtml, walk } from './i18n.mjs';
import { copy } from './site-copy.mjs';
export const origin = 'https://voxloom.app';
export const pagePath = (locale, page) => locale.prefix ? `/${locale.prefix}/${page}` : page === 'index.html' ? '/' : `/${page}`;
const inner = (html) => html.slice(html.indexOf('>') + 1, html.lastIndexOf('<'));
const plain = (html) => decode(inner(html).replace(/<[^>]*>/g, ''));

// Mark actual connected-script text, not all Latin technical/artwork descendants.
function connectedText(html) {
  const edits=[];
  walk(parseHtml(html), node => {
    if (['script','style','title'].includes(node.tag)) return;
    let cursor=node.innerStart, text=node.attrs.placeholder || '';
    for (const child of node.children) { text+=html.slice(cursor,child.start);cursor=child.end; }
    text+=html.slice(cursor,node.innerEnd);
    if (/[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Arabic}]/u.test(decode(text))) edits.push(node.innerStart-1);
  });
  for (const offset of edits.sort((a,b)=>b-a)) html=html.slice(0,offset)+' data-connected'+html.slice(offset);
  return html;
}

export function renderPage(source, page, locale, catalog) {
  const localized = locale.tag !== 'en';
  const options = {rtl: locale.dir === 'rtl', intactLetters: ['hi','ar','bn','ur','pa-Guru','pa-Arab'].includes(locale.tag)};
  const snippet = (key) => localized ? translateHtml(copy[key], catalog, options) : stripMarkers(copy[key]);
  let html = localized ? translateHtml(source, catalog, options) : stripMarkers(source);
  html = html.replace('<html lang="en"', `<html lang="${locale.tag}" dir="${locale.dir}"`);
  const path = pagePath(locale, page);
  if (localized) {
    html = html.replace(/(<link rel="canonical" href=")[^"]+/, `$1${origin}${path}`)
      .replace(/(<meta property="og:url" content=")[^"]+/, `$1${origin}${path}`)
      .replace(/(<meta property="og:image:alt" content=")[^"]+/, `$1${escapeHtml(plain(snippet('image')))}`);
    // Resolve every shared asset from the root. Page links and fragments stay in locale.
    html = html.replace(/\b(href|src)="([^"]+)"/g, (all, attr, value) => {
      if (/^(?:[a-z]+:|\/\/|#|\/)/i.test(value)) return all;
      const [file, fragment] = value.split('#');
      const target = ['.', './', 'index.html'].includes(file) ? pagePath(locale, 'index.html') : file.endsWith('.html') ? pagePath(locale, file) : `/${file}`;
      return `${attr}="${target}${fragment ? `#${fragment}` : ''}"`;
    });
    html = html.replace(/href="mailto:[^"]+"/g, () => {
      const target = pagePath(locale, page === 'index.html' ? page : 'download.html');
      const body = `${plain(snippet(page === 'index.html' ? 'homeMail' : 'guideMail'))} ${origin}${target}`;
      return `href="mailto:?subject=${encodeURIComponent(plain(snippet('subject')))}&amp;body=${encodeURIComponent(body)}"`;
    });
    const cssText = (key) => JSON.stringify(plain(snippet(key)) + ' ').replace(/</g, '\\3c ');
    const styles = page === 'changelog.html'
      ? `.dv-lines .ad::before{content:"+" / ${cssText('added')}}.dv-lines .ct::before{content:" " / ${cssText('unchanged')}}.dv-lines .dl::before{content:"\\2212" / ${cssText('removed')}}`
      : page === 'privacy.html' ? `.pm-disk::before{content:${cssText('disk')}}` : '';
    if (styles) html = html.replace('</head>', `<style>${styles}</style>\n</head>`);
    // Recalculate the closing animation's character count (English examples stay English).
    const line = catalog['Say your first sentence.'];
    if (line) html = html.replace(/(class="ll-line say"[^>]*style="--L:)\d+/, `$1${graphemes(line).length}`);
  }
  if (page !== 'get-mac.html') {
    const alternates = [...locales.map((l) => `<link rel="alternate" hreflang="${l.tag}" href="${origin}${pagePath(l, page)}">`), `<link rel="alternate" hreflang="x-default" href="${origin}${pagePath(locales[0], page)}">`].join('\n');
    html = html.replace(/(<link rel="canonical"[^>]*>)/, `$1\n${alternates}`);
  }
  const title = plain(snippet('language'));
  const navPage = page === 'get-mac.html' ? 'download.html' : page;
  const navigation = `<details id="languages" class="language-picker"><summary aria-label="${escapeHtml(title)}: ${escapeHtml(locale.name)}"><span lang="${locale.tag}" dir="${locale.dir}">${escapeHtml(locale.name)}</span></summary><nav class="language-panel" aria-label="${escapeHtml(title)}">${locales.map((l) => `<a href="${pagePath(l, navPage)}${l.tag === 'en' ? '?lang=en' : ''}" lang="${l.tag}" dir="${l.dir}" hreflang="${l.tag}"${l.tag === locale.tag ? ` aria-current="${page === 'get-mac.html' ? 'true' : 'page'}"` : ''}><span>${escapeHtml(l.name)}</span>${l.tag === locale.tag ? '<span class="language-check" aria-hidden="true">✓</span>' : ''}</a>`).join('')}</nav></details>`;
  const note = localized ? snippet('note') + (page === 'privacy.html' ? `<p class="locale-note"><a href="/privacy.html" hreflang="en">${inner(snippet('reference'))}</a></p>` : '') : '';
  html = html.replace('</footer>', `${navigation}${note}</footer>`).replace('</head>', '<script type="module" src="/language-preference.js"></script>\n</head>');
  return options.intactLetters ? connectedText(html) : html;
}

export function sitemap(pages) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + locales.flatMap((l) => pages.filter((p) => p !== 'get-mac.html').map((p) => `  <url><loc>${origin}${pagePath(l, p)}</loc></url>`)).join('\n') + '\n</urlset>\n';
}
export const robots = `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`;
