// Progressive enhancement only: static content and the native picker need no JS.
const supported = ['en', 'fr', 'es', 'de', 'it', 'pt-BR', 'ja', 'ko', 'zh-Hans', 'zh-Hant', 'hi', 'ar', 'bn', 'id', 'ur', 'pa-Guru', 'pa-Arab', 'ru', 'uk', 'pl', 'nl'];
const prefixes = ['', 'fr', 'es', 'de', 'it', 'pt-br', 'ja', 'ko', 'zh-hans', 'zh-hant', 'hi', 'ar', 'bn', 'id', 'ur', 'pa-guru', 'pa-arab', 'ru', 'uk', 'pl', 'nl'];
// The module is always at the site root, including when hosted under a PR path.
const moduleUrl = new URL(import.meta.url);
const root = moduleUrl.protocol === 'file:' ? '' : new URL('.', moduleUrl).pathname.slice(0, -1);
export const preferenceKey = 'voxloom-language' + root;
const supportedChoice = value => typeof value === 'string' && supported.includes(value) ? value : null;

export function initialDestination(url, saved, languages) {
  if (![root + '/', root + '/index.html'].includes(url.pathname)) return null;
  // This narrow signal also keeps explicit English usable when storage is blocked.
  if (url.searchParams.getAll('lang').length === 1 && url.searchParams.get('lang') === 'en') return null;
  const choice = supportedChoice(saved) || (Array.isArray(languages) ? languages.map(resolveLanguage).find(Boolean) : null) || 'en';
  const prefix = prefixes[supported.indexOf(choice)];
  return prefix ? `${root}/${prefix}/index.html${url.search}${url.hash}` : null;
}

export function resolveLanguage(value) {
  if (typeof value !== 'string' || !value || value.length > 100) return null;
  try {
    const locale = new Intl.Locale(value);
    const exact = supported.find(tag => tag.toLowerCase() === locale.baseName.toLowerCase());
    if (exact) return exact;
    if (locale.language === 'zh') {
      const script = locale.script || locale.maximize().script;
      return script === 'Hans' ? 'zh-Hans' : script === 'Hant' ? 'zh-Hant' : null;
    }
    if (locale.language === 'pa') {
      const script = locale.script || locale.maximize().script;
      return script === 'Guru' ? 'pa-Guru' : script === 'Arab' ? 'pa-Arab' : null;
    }
    const scripts = { hi: 'Deva', ar: 'Arab', bn: 'Beng', id: 'Latn', ur: 'Arab', ru: 'Cyrl', uk: 'Cyrl', pl: 'Latn', nl: 'Latn' };
    if (Object.hasOwn(scripts, locale.language) && locale.script && locale.script !== scripts[locale.language]) return null;
    if (locale.language === 'pt') return 'pt-BR';
    return supportedChoice(locale.language);
  } catch { return null; }
}

export function enhanceLanguagePicker(window) {
  const { document, location, navigator } = window;
  let saved = null;
  try { saved = window.localStorage.getItem(preferenceKey); } catch { /* Storage is optional. */ }
  const destination = initialDestination(new URL(location.href), saved, navigator.languages || [navigator.language]);
  if (destination) { location.replace(destination); return; }
  const picker = document.querySelector('#languages');
  if (picker) {
    const bindings = [];
    for (const link of picker.querySelectorAll('a[hreflang]')) {
      const choice = supportedChoice(link.hreflang);
      if (!choice) continue;
      const url = new URL(link.href);
      const prefix = prefixes[supported.indexOf(choice)];
      const allowed = ['index.html', 'download.html', 'privacy.html', 'changelog.html'].map(page => prefix ? `/${prefix}/${page}` : page === 'index.html' ? '/' : `/${page}`);
      if (url.origin !== location.origin || !allowed.some(path => root + path === url.pathname)) continue;
      bindings.push({link, choice, path:url.pathname});
    }
    const refreshLinks = () => {
      const current = new URL(location.href);
      for (const {link, choice, path} of bindings) {
        const target = new URL(path, current.origin);
        target.search = current.search;
        target.searchParams.delete('lang');
        // Carry manual English intent on every English page, not only home.
        if (choice === 'en') target.searchParams.set('lang', 'en');
        target.hash = current.hash;
        link.href = target.pathname + target.search + target.hash;
      }
      // With blocked storage, ordinary own-site links must retain the choice.
      // An explicit URL signal affects navigation only; it never saves a preference.
      if (document.documentElement.lang === 'en' && current.searchParams.getAll('lang').length === 1 && current.searchParams.get('lang') === 'en') {
        const englishPaths = ['/', '/index.html', '/download.html', '/get-mac.html', '/privacy.html', '/changelog.html'];
        for (const link of document.querySelectorAll('a[href]:not([hreflang])')) {
          const target = new URL(link.href);
          if (target.origin !== current.origin || !englishPaths.some(path => root + path === target.pathname)) continue;
          target.searchParams.set('lang', 'en');
          link.href = target.pathname + target.search + target.hash;
        }
      }
    };
    refreshLinks();
    window.addEventListener('hashchange', refreshLinks);
    window.addEventListener('popstate', refreshLinks);
    for (const {link, choice} of bindings) {
      // Refresh before context-menu/new-tab use as well as ordinary activation.
      link.addEventListener('pointerdown', refreshLinks);
      const remember = event => {
        if (event.type === 'auxclick' && event.button !== 1) return;
        refreshLinks();
        try { window.localStorage.setItem(preferenceKey, choice); } catch { /* Ordinary link still works. */ }
      };
      link.addEventListener('click', remember);
      link.addEventListener('auxclick', remember);
    }
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && picker.open) {
        picker.open = false;
        picker.querySelector('summary').focus();
      }
    });
    document.addEventListener('pointerdown', event => {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    });
  }
  document.documentElement.dataset.languageReady = 'true';
}

if (typeof window !== 'undefined') enhanceLanguagePicker(window);
