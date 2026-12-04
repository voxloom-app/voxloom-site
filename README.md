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

Open http://localhost:8080 to preview the generated site. The build publishes an explicit allowlist of 66 files: 50 HTML pages, the existing shared assets, `sitemap.xml` and `robots.txt`. Documentation, catalogs, tests, scripts and local environment files are never published. `BUILD_OUTPUT` can select `public/` or a strict descendant of Node's `os.tmpdir()` outside repository source; the temporary-directory root, repository root and source directories are rejected.

Pages include no client-side JavaScript by default except `get-mac.html`: its existing inline script starts the DMG download one second after load, with a three-second upper bound. A `<noscript>` refresh and visible retry link cover browsers without JavaScript. Download buttons open this page; historical changelog downloads remain direct links.

### Optional analytics

Analytics are off by default. Set `VOXLOOM_ANALYTICS=1` at build time to inject the same-origin Vercel Web Analytics script and its `window.va` stub on every page, and the translated privacy-page analytics card. Leave the flag unset or empty for no analytics script or card. Every other value fails before writing output. This flag is not a token.

`/_vercel/insights/script.js` is provided by the hosting platform only when analytics are enabled there. On a local static server the enabled build's script returns 404 without blocking the page. Downloads can be counted as page views of `/get-mac.html` and its nine localized equivalents. Localization adds no language detection, redirects, cookies, stored preferences or network requests.

## Localization

Supported website locales are exactly `en`, `fr`, `es`, `de`, `it`, `pt-BR`, `ja`, `ko`, `zh-Hans` and `zh-Hant`.

English stays unprefixed, with `/` as its canonical home and existing `.html` page URLs unchanged. Other locales use explicit file paths: `/fr/index.html`, `/fr/download.html`, and so on. Prefixes are `fr`, `es`, `de`, `it`, `pt-br`, `ja`, `ko`, `zh-hans` and `zh-hant`. Using explicit `index.html` links avoids relying on directory-index redirects under `trailingSlash: false`. Shared assets are root-absolute in translated pages.

Each page has an accessible header link to the ten native-language choices in the footer; no JavaScript is needed. Switching languages preserves the page. From `get-mac.html`, language choices open the install guide instead of triggering another download. Fragment IDs are never translated. The four indexable page families have reciprocal `hreflang` links, an English `x-default`, self canonicals and OG URLs. All ten download-handoff pages stay `noindex`, without hreflang or sitemap entries. The generated sitemap contains 40 URLs.

Website language is not app-language or speech-recognition support. The site continues to describe v0.6.0 and recommend English speech models. Dictation examples remain explicitly English with `lang="en"`; quoted app labels and technical identities are kept as reference text. Translated pages disclose this distinction and the English social image. The privacy page also links its English reference. These translations are AI-authored and have not received fluent-human review; wording corrections are welcome.

### Editing copy and catalogs

The five root HTML files are the single source of English copy, markup, URLs, release versions and technical values. `scripts/site-copy.mjs` holds the conditional analytics card and other build-owned copy. Nine flat JSON catalogs in `i18n/` contain translated message values, not HTML templates.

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

`extract` prints an empty-value template with the exact current keys. `context` includes the original English HTML and page for each message. Merge changed keys into all nine existing catalogs rather than replacing their translations with the empty template. Remove obsolete keys. `status` validates completeness, unused/duplicate keys, nonempty strings and placeholder structure without building. Invalid catalogs fail the build before existing output is deleted, even when their copy is only used in the other analytics mode.

New prose and accessible labels must be marked explicitly; the source-coverage test catches unmarked text. Do not mark an entire illustration as English just to avoid translating its context. Keep Simplified and Traditional Chinese catalogs independent. Adding another website locale is a deliberate registry, catalog, navigation, sitemap and acceptance-test change, not an inferred regional fallback.

## Checks and browser QA

`npm run check` validates English release semantics, all 50 built pages in both analytics modes, catalog coverage, escaped text, local links/fragments and ARIA references, protected markup/technical values, metadata, download behavior, assets, the 66-file public allowlist and unfinished content markers. The repository's CI runs these checks as well.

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

Build first. Playwright must already have a compatible Chromium installed; its usual `PLAYWRIGHT_BROWSERS_PATH` override is supported. Evidence must be outside the repository. The harness owns a temporary loopback server and browser, checks all 50 pages at 1440, 1024, 800, 390, 360 and 320 pixels in both color schemes, and exercises no-JS language navigation, keyboard access, a practice field, pause/reduced-motion behavior, and both download redirects. External download requests are intercepted and aborted, not downloaded. It writes JSON results and desktop/mobile screenshots, then closes its owned server/browser. Repeat after each analytics-mode build.

Hosting-preview routing and fluent-language wording review remain separate from local static-browser checks. If a public URL changes, update canonical/OG URLs, alternates, sitemap, links and tests together.

## Content updates

The site targets Voxloom **v0.6.0**, dated December 1, 2026. Download labels, universal DMG/ZIP filenames, checksum links and current release notes target v0.6.0. Versions and URLs are static source, not a runtime lookup of the latest GitHub release. Historical v0.5.0, v0.4.0, v0.3.0 and v0.2.0 changelog entries retain their original asset links.

Release changes can be prepared and reviewed before the app release exists. Keep a launch PR unmerged until its target assets are public.

Before merging future launch updates:

- Verify public DMG, ZIP, `SHA256SUMS`, release-page and comparison links. Check downloaded artifacts against the published checksums.
- Confirm the final feature scope and interface/speech-language claims against the tagged app release, not unreleased localization work. The v0.6.0 notes cover app PRs #198 to #200, #202, #204 to #206 and #209.
- Confirm system requirements and validate signing/notarization on the actual artifacts before asserting them in pages.
- Add the actual publication date; do not invent it while preparing a release.
- Update active labels, asset URLs (including the DMG link and `<noscript>` refresh), filenames, notes and tests together. Protected tokens propagate from source, but new or changed prose needs all nine catalogs updated.
- Run catalog validation, checks, both builds and desktop/mobile preview. Keep older changelog sections and their links intact.

## Product text

Run `bash scripts/rename.sh "NewName"` to change capitalized product text in HTML/CSS, catalogs and build-owned copy while leaving lowercase app repository URLs unchanged. Reverse with `OLD=NewName bash scripts/rename.sh Voxloom`.

The replacement is literal, not a markup or JavaScript escaping operation; review any name containing syntax-sensitive characters. Undo is only lossless if the new name did not already occur. Review the diff and run checks after changes. Repository links and public URLs are separate from the displayed product name.
