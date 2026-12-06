# Voxloom website

Static marketing site for [Voxloom](https://github.com/voxloom-app/voxloom), an on-device dictation app for macOS. The desktop app and its releases are maintained separately.

Visit the [website](https://voxloom.app/).

## Local development

Use Node.js 24. The site uses plain HTML and CSS, with no third-party npm dependencies, application backend or client-side translation framework. Localization happens at build time.

```sh
npm ci --ignore-scripts
npm run check
npm run build
python3 -m http.server --directory public 8080
```

Open http://localhost:8080 to preview the generated site. The build publishes an explicit allowlist of 122 files: 105 HTML pages (21 locales × five page families) and 17 non-HTML files comprising the existing shared assets, `language-preference.js`, `sitemap.xml` and `robots.txt`. Documentation, catalogs, tests, build/QA scripts and local environment files are never published. `BUILD_OUTPUT` can select `public/` or a strict descendant of Node's `os.tmpdir()` outside repository source; the temporary-directory root, repository root and source directories are rejected.

Pages include one small same-origin module, `language-preference.js`, for progressive language selection, preference storage and picker dismissal. All translated content and the native footer picker work without JavaScript. `get-mac.html` retains its existing inline script: it starts the DMG download one second after load, with a three-second upper bound. Its unchanged `<noscript>` refresh and visible retry link cover browsers without JavaScript. Download buttons open this page; historical changelog downloads remain direct links.

### Optional analytics

Analytics are off by default. Set `VOXLOOM_ANALYTICS=1` at build time to inject the same-origin Vercel Web Analytics script and its `window.va` stub on every page, and the translated privacy-page analytics card. Leave the flag unset or empty for no analytics script or card. Every other value fails before writing output. This flag is not a token.

`/_vercel/insights/script.js` is provided by the hosting platform only when analytics are enabled there. On a local static server the enabled build's script returns 404 without blocking the page. Downloads can be counted as page views of `/get-mac.html` and its 20 localized equivalents. Language selection is independent of analytics; it uses browser preferences, never IP addresses or geolocation. The language module stores only a supported language tag under `voxloom-language` in localStorage, with no visitor identifier, cookie, network API or third-party service.

## Localization

Supported website locales are exactly `en`, `fr`, `es`, `de`, `it`, `pt-BR`, `ja`, `ko`, `zh-Hans`, `zh-Hant`, `hi`, `ar`, `bn`, `id`, `ur`, `pa-Guru`, `pa-Arab`, `ru`, `uk`, `pl` and `nl`: 21 selectable locales across 19 languages when the Chinese and Punjabi script pairs are each counted once. See the [sourced language-coverage matrix](docs/language-coverage.md) for the edition-specific ranking rationale, explicit VOXL-011 additions, script decisions and retained variants. Script or regional variants do not count as extra ranked languages.

English stays unprefixed, with `/` as its canonical home and existing `.html` page URLs unchanged. Other locales use explicit file paths: `/fr/index.html`, `/fr/download.html`, and so on. Prefixes are `fr`, `es`, `de`, `it`, `pt-br`, `ja`, `ko`, `zh-hans`, `zh-hant`, `hi`, `ar`, `bn`, `id`, `ur`, `pa-guru`, `pa-arab`, `ru`, `uk`, `pl` and `nl`. Using explicit `index.html` links avoids relying on directory-index redirects under `trailingSlash: false`. Shared assets are root-absolute in translated pages.

`ar` targets Modern Standard Arabic, not all spoken Arabic varieties. The independent Simplified and Traditional Chinese catalogs serve written Mandarin localization, not Cantonese or every Chinese variety. Portuguese remains Brazilian Portuguese (`pt-BR`), with no separate `pt-PT` catalog. Punjabi has independent Gurmukhi (`pa-Guru`) and Shahmukhi / Arabic-script (`pa-Arab`) catalogs. The `ar`, `ur` and `pa-Arab` pages use RTL direction; all other locales use LTR. Website localization does not expand the desktop app's interface or speech-language support.

The header has no language UI. Each footer has a compact native-language summary with a chevron, opening a dark two-column panel above it. Twenty-one ordinary native-language links and a green current-language check work with JavaScript disabled; mobile options have at least 44px touch targets. Enter/Space toggle the native disclosure and Tab reaches its links. With JavaScript, Escape closes it and restores summary focus; clicking outside dismisses it. Switching languages preserves the page; from `get-mac.html`, choices open the install guide rather than another download. JavaScript also carries the current query and fragment to the selected page, refreshing targets after section navigation and before activation. Primary-button, keyboard, modified-click and native middle-button choices are remembered when storage works. The reserved `lang` signal is removed before adding it for an English choice. Without JavaScript, links preserve the page but use their static query/fragment. Fragment IDs are never translated.

Automatic selection runs only on the initial unprefixed homepage (`/` or `/index.html`). Priority is: one exact `lang=en` query signal, then a saved supported manual choice, then the first supported entry in `navigator.languages` (or `navigator.language`), then English. Browser tags are validated with `Intl.Locale`, matching exact supported tags before base-language fallback. Portuguese regions fall back to `pt-BR`; Chinese uses the explicit script or `Intl.Locale.maximize()` to infer Hans for CN/SG and Hant for TW/HK/MO. Punjabi uses the explicit script or likely-subtag inference: bare `pa` and `pa-IN` default to `pa-Guru`, while `pa-PK` selects `pa-Arab`. An explicit Punjabi script takes precedence over region. Unsupported explicit scripts such as `zh-Latn` and `pa-Latn` are skipped, not collapsed to a supported writing system. Unknown browser preferences are skipped in order. Stored values must be exact supported tags; malformed, garbage and unsupported future values are ignored.

Explicit localized homes, deep links and all download, get-mac, privacy and changelog URLs are never automatically overridden. Following a shared localized URL does not save a preference: only activating a picker link does. Detection uses replacement history to avoid Back loops, preserving query/fragment. English picker links include `?lang=en`, and English pages carrying that signal retain it on ordinary own-site links (including the logo), so selecting English cannot bounce back to a French browser preference when storage throws or is blocked; the signal remains usable through reload/Back and in-site navigation. Other query values (including URLs) are never redirect destinations or language overrides. Storage failures do not prevent detection or ordinary navigation. With JavaScript disabled there is no automatic selection or persistence, just fully translated static pages and the working manual picker.

The four indexable page families retain reciprocal `hreflang` links, an English `x-default`, self canonicals and OG URLs. All 21 download-handoff pages stay `noindex`, without hreflang or sitemap entries. The generated sitemap contains 84 URLs (21 locales × four indexable page families).

Website language is not app-language or speech-recognition support. The site continues to describe v0.6.0 and recommend English speech models. Dictation examples remain explicitly English with `lang="en"`; quoted app labels and technical identities are kept as reference text. Translated pages disclose this distinction and the English social image. The privacy page also links its English reference. These translations are AI-authored and have not received fluent-human review; wording corrections are welcome.

### Editing copy and catalogs

The five root HTML files are the single source of English copy, markup, URLs, release versions and technical values. `scripts/site-copy.mjs` holds the conditional analytics card and other build-owned copy. Twenty flat JSON catalogs in `i18n/` contain translated message values, not HTML templates.

Markers in source are stripped from every built page:

- `data-t` marks a whole message, including inline markup. Do not nest translation units. Split a parent message when a child needs separate translation or a translated attribute.
- `data-t-attr="aria-label placeholder"` lists translated attributes. Metadata uses `content`.
- `data-t-letters="Say your first sentence."` regenerates the closing animated heading from translated text, keeping its accessible equivalent in sync.
- `data-en` preserves an English dictation example and adds `lang="en"` in translated output.
- `data-opaque` preserves a product identity or technical illustration value. `<code>`, `<kbd>` and protected technical tokens are opaque automatically.

Templates use balanced elements and quoted attributes; the build uses a small source scanner rather than a browser HTML-repair parser. Inline tags, links, commands, shortcut keys, brands, model names, numbers, versions and ISO dates become numbered placeholders. A paired `{1}...{/1}` preserves an inline tag; a standalone `{2}` preserves an opaque value or void element. Keep every placeholder, its multiplicity and its nesting/parentage. Sibling phrases may be reordered for natural grammar. Translated text is HTML-escaped; catalogs cannot replace URLs, attributes or executable code.

```sh
npm run i18n -- status
npm run i18n -- context
node scripts/i18n-cli.mjs extract > catalog-template.json
```

`extract` prints an empty-value template with the exact current keys. `context` includes the original English HTML and page for each message. Merge changed keys into all 20 existing catalogs rather than replacing their translations with the empty template. Remove obsolete keys. `status` validates completeness, unused/duplicate keys, nonempty strings and placeholder structure without building. Invalid catalogs fail the build before existing output is deleted, even when their copy is only used in the other analytics mode.

New prose and accessible labels must be marked explicitly; the source-coverage test catches unmarked text. Do not mark an entire illustration as English just to avoid translating its context. Keep Simplified and Traditional Chinese catalogs independent, and likewise keep Gurmukhi and Shahmukhi Punjabi catalogs independent. Adding another website locale is a deliberate registry, catalog, navigation, sitemap and acceptance-test change, not an inferred regional fallback.

## Checks and browser QA

`npm run check` validates English release semantics, all 105 built pages in both analytics modes, catalog coverage, escaped text, local links/fragments and ARIA references, protected markup/technical values, metadata, download behavior, assets, the 122-file public allowlist, preference resolution, RTL direction and unfinished content markers. The repository's CI runs these checks as well. These commands describe validation coverage, not a recorded VOXL-009/VOXL-011 test result.

Run checks and builds in both modes before submitting a content change:

```sh
npm run check
npm run build
VOXLOOM_ANALYTICS=1 npm run check
VOXLOOM_ANALYTICS=1 npm run build
```

Optional browser QA can reuse an existing Playwright installation without adding a site dependency:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs \
QA_OUTPUT=/path/to/external-evidence \
npm run qa:browser
```

Build first. Playwright must already have a compatible Chromium installed; its usual `PLAYWRIGHT_BROWSERS_PATH` override is supported. Evidence must be outside the repository. The harness owns a temporary loopback server and browser, checks all 105 pages at 1440, 1024, 800, 390, 360 and 320 pixels in both color schemes (1,260 full-site layout cases per analytics mode), including open-panel and option text ranges within the viewport and panel. It also exercises no-JS manual navigation, keyboard access/dismissal, browser-preference priority, storage failures, explicit English selection, query/fragment and Back behavior, a practice field, pause/reduced-motion behavior, and both download redirects. Focused geometry checks also scroll the privacy index, open its data map, fill the practice field, and sample the animated Mail scene. They catch text crossing a column or control even when the page itself fits the viewport. These probes are not part of the 1,260-case layout count. External requests are intercepted without downloading: layout-only handoff attempts receive a synthetic 204 so the page remains usable, while the dedicated redirect-timing probes abort the attempted navigation. It writes JSON results and desktop/mobile screenshots, then closes its owned server/browser. Repeat after each analytics-mode build; reduced-width or picker-only runs are not the full-site sweep.

Hosting-preview routing and fluent-language wording review remain separate from local static-browser checks. If a public URL changes, update canonical/OG URLs, alternates, sitemap, links and tests together.

## Content updates

The site targets Voxloom **v0.6.0**, dated December 1, 2026. Download labels, universal DMG/ZIP filenames, checksum links and current release notes target v0.6.0. Versions and URLs are static source, not a runtime lookup of the latest GitHub release. Historical v0.5.0, v0.4.0, v0.3.0 and v0.2.0 changelog entries retain their original asset links.

Release changes can be prepared and reviewed before the app release exists. Keep a launch PR unmerged until its target assets are public.

Before merging future launch updates:

- Verify public DMG, ZIP, `SHA256SUMS`, release-page and comparison links. Check downloaded artifacts against the published checksums.
- Confirm the final feature scope and interface/speech-language claims against the tagged app release, not unreleased localization work. The v0.6.0 notes cover app PRs #198 to #200, #202, #204 to #206 and #209.
- Confirm system requirements and validate signing/notarization on the actual artifacts before asserting them in pages.
- Add the actual publication date; do not invent it while preparing a release.
- Update active labels, asset URLs (including the DMG link and `<noscript>` refresh), filenames, notes and tests together. Protected tokens propagate from source, but new or changed prose needs all 20 catalogs updated.
- Run catalog validation, checks, both builds and desktop/mobile preview. Keep older changelog sections and their links intact.

## Product text

Run `bash scripts/rename.sh "NewName"` to change capitalized product text in HTML/CSS, catalogs and build-owned copy while leaving lowercase app repository URLs unchanged. Reverse with `OLD=NewName bash scripts/rename.sh Voxloom`.

The replacement is literal, not a markup or JavaScript escaping operation; review any name containing syntax-sensitive characters. Undo is only lossless if the new name did not already occur. Review the diff and run checks after changes. Repository links and public URLs are separate from the displayed product name.
