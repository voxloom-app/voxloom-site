# Website language coverage (VOXL-009 and VOXL-011)

## Scope and evidence

This is a **website-localization** decision, not a desktop-app or speech-recognition support list. The website still describes Voxloom v0.6.0 and recommends English speech models. Dictation examples stay English; app labels, commands, model names, release identifiers and download targets remain reference text. Translations are **AI-authored and have not received fluent-human review**. A complete catalog or passing layout check does not establish translation quality or app-language support.

The ranking baseline is the **2026 Ethnologue 200, twenty-ninth edition**, retrieved December 4, 2026. It measures native plus second-language speakers and ranks individual languages, not combined macrolanguages.[1] This is an edition-specific selection rationale, not a promise to track future rankings automatically.

Unicode's **CLDR 49** charts, retrieved December 4, 2026, inform script and default-locale decisions. The script chart is not exhaustive; likely-subtag defaults are heuristics, not rules about an individual's preferred writing system.[2][3] The implementation must honor explicit supported scripts and the user's manual choice.

## Coverage matrix

The rank column reproduces only Ethnologue's published top ten.[1] Script selection is informed by CLDR; locale tags, URL prefixes, text direction and retained coverage below are this site's decisions, not claims that either publisher has reviewed these translations.[2][3] English copy is source HTML; every other row has its own JSON catalog.

| 2026 rank | Website language / written form | Locale tag | URL prefix | Direction | Project decision |
| --- | --- | --- | --- | --- | --- |
| 1 | English | `en` | none | LTR | Retain source language |
| 2 | Mandarin Chinese, Simplified | `zh-Hans` | `zh-hans` | LTR | Retain independent catalog |
| 2 | Mandarin Chinese, Traditional | `zh-Hant` | `zh-hant` | LTR | Retain independent catalog; same ranked language |
| 3 | Hindi, Devanagari | `hi` | `hi` | LTR | Add |
| 4 | Spanish | `es` | `es` | LTR | Retain |
| 5 | Modern Standard Arabic | `ar` | `ar` | RTL | Add; source names the ranked entry “Standard Arabic” |
| 6 | French | `fr` | `fr` | LTR | Retain |
| 7 | Bengali / Bangla | `bn` | `bn` | LTR | Add |
| 8 | Portuguese, Brazil | `pt-BR` | `pt-br` | LTR | Retain existing regional variant |
| 9 | Indonesian, Latin | `id` | `id` | LTR | Add |
| 10 | Urdu, Arabic script | `ur` | `ur` | RTL | Add |
| — | German | `de` | `de` | LTR | Retain existing coverage |
| — | Italian | `it` | `it` | LTR | Retain existing coverage |
| — | Japanese | `ja` | `ja` | LTR | Retain existing coverage |
| — | Korean | `ko` | `ko` | LTR | Retain existing coverage |
| — | Russian | `ru` | `ru` | LTR | Add in VOXL-011 |
| — | Ukrainian | `uk` | `uk` | LTR | Add in VOXL-011 |
| — | Polish | `pl` | `pl` | LTR | Add in VOXL-011 |
| — | Dutch | `nl` | `nl` | LTR | Add in VOXL-011 |
| — | Punjabi, Gurmukhi | `pa-Guru` | `pa-guru` | LTR | Explicit project candidate; add independent catalog |
| — | Punjabi, Shahmukhi / Arabic script | `pa-Arab` | `pa-arab` | RTL | Same candidate; add independent catalog |

This is **21 selectable locales across 19 languages**, counting each Chinese or Punjabi script pair once. Script and region variants do not add ranked languages. Punjabi was explicitly selected for this project; it is **not in this source's top ten**, and no combined Punjabi population or rank is inferred.[1] A dash means “not a top-ten entry in the consulted table,” not a claimed rank below it.

VOXL-011 explicitly adds Russian, Ukrainian, Polish and Dutch without a population-ranking claim. Other languages are deferred in this ticket. Each has an independent catalog, native footer label and matching lowercase URL prefix. Russian and Ukrainian target Cyrillic, Polish and Dutch target Latin; browser regions fall back to their language catalog (including `nl-BE` → `nl`). Unsupported explicit scripts such as `ru-Latn`, `uk-Latn`, `pl-Cyrl` and `nl-Arab` are skipped rather than silently relabeled. These choices do not add desktop-interface or speech-model support.

## Script and variety decisions

### Punjabi

CLDR lists both Arabic (`Arab`) and Gurmukhi (`Guru`) for Punjabi. Its likely-subtag examples include `pa → pa_Guru_IN`, `pa_PK → pa_Arab_PK` and `pa_Arab → pa_Arab_PK`.[2][3] The website therefore provides both forms rather than treating one catalog as universal Punjabi or mechanically transliterating it into the other.

- `pa`, `pa-IN` and other script-unspecified Punjabi preferences use the inferred script: Gurmukhi by default, Arabic for Pakistan.
- `pa-PK` resolves to `pa-Arab`.
- An explicit supported script wins over region: `pa-Guru-PK` resolves to `pa-Guru`; `pa-Arab-IN` resolves to `pa-Arab`.
- An unsupported explicit script such as `pa-Latn` is skipped so the next browser preference can be considered. It must not silently become Gurmukhi.
- `pa-Guru.json` and `pa-Arab.json` remain separate, complete catalogs. “Shahmukhi” is the website's descriptive name for its Punjabi Arabic-script option; the script tag is `Arab`.

### Arabic, Urdu, Hindi, Bengali and Indonesian

The new catalogs target Modern Standard Arabic in Arabic script, Urdu in Arabic script, Hindi in Devanagari, Bengali in Bangla script and Indonesian in Latin script. These script choices agree with CLDR's likely subtags.[3] The `ar` catalog does **not** claim all spoken Arabic varieties, and the rank is not a total for the Arabic macrolanguage.[1] The site uses `dir="rtl"` for `ar`, `ur` and `pa-Arab`, and LTR for the other locales. Technical/reference text needs appropriate bidirectional isolation rather than translated identifiers or reversed URLs.

### Retained Chinese and Portuguese variants

`zh-Hans` and `zh-Hant` remain independent written-localization catalogs serving the Mandarin coverage decision. They do **not** establish Cantonese localization or coverage of every Chinese language variety. CLDR lists Simplified and Traditional scripts and likely-subtag defaults for Chinese, including Traditional for Taiwan, Hong Kong and Macao.[2][3] Browser matching preserves explicit Hans/Hant; otherwise `Intl.Locale.maximize()` infers the script. Existing CN/SG → Hans and TW/HK/MO → Hant behavior is retained. An unsupported explicit script such as `zh-Latn` is skipped.

The existing Portuguese catalog stays `pt-BR`; there is no separate `pt-PT` catalog. Portuguese browser regions continue to fall back to Brazilian Portuguese. CLDR's default for bare `pt` is Brazilian Portuguese, but routing every Portuguese region to the one available catalog is an explicit product fallback, not a claim of equivalent regional wording.[3]

## Navigation and generated output

All 21 locales cover the same five page families: `index.html`, `download.html`, `get-mac.html`, `privacy.html` and `changelog.html`. English keeps `/` as its canonical home and existing unprefixed `.html` paths. Localized paths use the exact prefixes above and explicit filenames, including `/pa-guru/index.html` and `/pa-arab/index.html`.

The footer exposes 21 ordinary native-language links without JavaScript; it is not a header control. Language switching preserves the page, except that `get-mac.html` switches to the install guide to avoid another automatic download. JavaScript progressively adds preference storage, current query/fragment preservation and dismissal behavior. Automatic selection remains limited to the initial unprefixed homepage, in this order:

1. One exact `lang=en` query signal.
2. A saved, exact supported manual choice.
3. The first supported browser language, using validated locale tags and script-aware matching.
4. English.

Explicit localized URLs and deep links are never automatically overridden. Following a shared URL does not save a preference. Storage failures, invalid preferences and no-JavaScript navigation retain their existing behavior; language detection uses no IP address, geolocation or network service. See the [README](../README.md#localization) for the full preference contract.

Counts are derived from the locale registry, `pages` / `outputFiles()` in `scripts/site-build.mjs`, and the exclusion of `get-mac.html` in `scripts/localized-pages.mjs`:

| Generated surface | Count |
| --- | ---: |
| Locales / footer links | 21 |
| Translated JSON catalogs, excluding English source HTML | 20 |
| HTML files: 21 locales × 5 page families | 105 |
| Indexable URLs: 21 locales × 4 page families | 84 |
| Noindex download-handoff pages | 21 |
| Non-HTML files in the public allowlist | 17 |
| Total published files: 105 HTML + 17 non-HTML | 122 |
| Full-site layout cases per analytics mode: 21 × 5 × 6 widths × 2 color schemes | 1,260 |

Each of the four indexable page families has self canonicals, matching OG URLs, reciprocal locale alternates and English `x-default`. Download-handoff pages remain `noindex` and absent from the sitemap and hreflang sets. Catalogs, source markers, documentation, tests and QA evidence are not public-build files. The analytics flag does not change these counts.

## Validation and remaining review

These are commands and acceptance expectations, **not a claim that VOXL-009/VOXL-011 tests or fluent-language review have already passed**:

```sh
npm run i18n -- status
npm run check
npm run build
VOXLOOM_ANALYTICS=1 npm run check
VOXLOOM_ANALYTICS=1 npm run build
```

Catalog status checks completeness and placeholder structure. The checks should cover all locales, public-output counts, metadata, links, protected reference values, language matching and RTL direction. After each analytics-mode build, run the optional `npm run qa:browser` command with an existing Playwright installation and an external evidence directory as described in the README. The default full-site sweep has 1,260 layout cases per mode; picker, preference, no-JavaScript and download-timing probes are additional checks, not part of that total. Reduced-width or picker-only runs must not be reported as the full sweep.

Review RTL layout, mixed-direction reference text, script-specific font rendering and both Punjabi catalogs independently. Fluent-human wording review and hosting-preview routing review remain separate release work. Do not equate catalog presence, AI translation, or browser geometry checks with verified fluent-language quality.

## Sources

[1] https://www.ethnologue.com/insights/ethnologue200 — Ethnologue 200 — 2026, twenty-ninth edition
[2] https://www.unicode.org/cldr/charts/49/supplemental/languages_and_scripts.html — Unicode CLDR 49 — Languages and Scripts
[3] https://www.unicode.org/cldr/charts/49/supplemental/likely_subtags.html — Unicode CLDR 49 — Likely Subtags
