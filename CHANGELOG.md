# Changelog

## Unreleased

### Upgrading from 0.3.0

- `page.data.i18n.dictionaries` and `event.locals.i18n.dictionaries` no longer hold the texts of the layouts, nor those of a route that needs every key: they're in `shared`. Only code that reads these itself has to change; `t()`, `<T>` and `translator()` read both.
- A build may list `t()` calls that run only once. Their texts were already stuck in one language.

### Added

- **A navigation only brings the new page's own texts.** The layouts' were sent again with every page; the browser now keeps them. Nothing to set up.
- **A change of the query alone, such as `?sort=price`, no longer asks the server for the page's texts,** in cookie and domain mode.
- **The plugin points at `t()` calls that run only once**, such as `const label = t('…')` or `export const TABS = [{ label: t('…') }]`, whose text keeps its first language. In a file outside components, that's the first visitor's, for everyone.
- `withLocale(code, run)`, on the server: `t()` in another language than the visitor's, for e-mails and jobs.
- `setTestLocale(code)`, from `@plcharriere/svelte-i18n/testing`.

### Fixed

- **Routes no longer ship every text by mistake.** The build took `{#if a}{t('x')}{:else}<List render={row => row.name} />{/if}`, or `{a ? t('x') : name}` before such an arrow function, for a `t` it couldn't follow. `const tr = s.t` no longer counts either, unless `s` is an i18n instance or an import.
- **Keys no longer go missing without a warning** in the same places: a `t` handed on in one `{…}` (`menu(t)`, `<Child {t} />`) could be hidden by an arrow function in another.
- In cookie mode, following a link with `?lang=` could leave texts in the old language: those a server load made with `t()`, and the whole page if the link redirected back to it.
- The list of keys per route repeated those of the layouts for each route, which could add megabytes to the server code of a large app.
- The README said Svelte warns about `const label = t('…')`. It doesn't.

## 0.3.0

Requires **SvelteKit 3** and **Svelte 5.57.1** or later. For SvelteKit 2, stay on 0.2.9.

### Upgrading from 0.2.9

- **Use the `goto` that `createI18n()` returns** instead of the one from `$app/navigation`. In path mode it stays in the active locale and keeps its options and its promise. SvelteKit's own `goto('/x')` is still caught, but late: its options are lost, and during another navigation it lands in the default locale.
- **The Vite plugin keeps the full locale files out of the browser build.** Browser code that calls `loadDictionary()` or `loadChain()` needs `svelteI18n({ clientLocales: true })`.
- **More routes may ship every key.** A `t` the scanner can't follow (`keys.map(t)`, `<Child {t} />`, an `import()` whose module isn't a plain string) used to lose its keys silently. Its routes now ship everything, and the build says where.
- `setLocale()` keeps the scroll position and focus.
- In domain mode, `setLocale()` called on `localhost` goes to `<code>.localhost` instead of the real domain.
- A `parent` that isn't in `locales` throws at setup, and so do a `domains` entry that isn't a host (`https://example.fr`) in domain mode, and an invalid locale code (`zh_TW`) with `strict: true`.
- In cookie mode, pages are sent with `Vary: Cookie`.
- In the browser, `getCachedDictionary()` no longer returns the current page's dictionaries.
- The setup of `+layout.server.ts` got shorter: `export const load = (event) => ({ i18n: getI18nPageData(event) });`. The previous one still works.

### Added

- `<T>`: links, bold and components inside messages. `<T key="signup.terms">` shows `Accept the <terms>terms</terms>` through the page's `terms` snippet.
- `goto(url, options?)` and `localizeHref(href, locale?)`.
- `translator(data)`: a `t()` for universal loads (`+page.ts`, `+layout.ts`).
- `getI18nPageData(event)` for the root layout load.
- `paths.base` support, and links and redirects built with SvelteKit's `resolve()`.
- `detectLocale`, in cookie mode: first visits use the browser's language (`Accept-Language`).
- `svelteI18n({ localeAssets: true })`: the texts ship as static files instead of server code, for very large translations.
- The build checks the translations: missing texts, broken messages, and params or tags that differ from the default locale's. `svelteI18n({ check: 'error' })` makes it fail on them.
- `cookieOptions`: the locale cookie's `path`, `domain`, `sameSite` and `maxAge`.
- In domain mode, `fr.localhost:5173` is the French site, in development and preview, and switching languages stays on `localhost`.
- `timeZone`, so that dates don't change when a page hydrates.
- `seo: { origin, keepParams }`.
- `warnings: false`, to silence diagnostics.
- Development advice for an apostrophe that disables a placeholder (`d'{count}`), a late `goto`, and prerendering without `paths.origin`.
- Remote functions run in the locale of the page that calls them.

### Fixed

- **Locale lost** on redirects from enhanced forms and data requests, on `redirect(303, resolve('/x'))`, on redirects thrown by a later handle, and on links to another locale built with `resolve()`.
- **Links** rendered or updated after hydration weren't localized, nor was a button's `formaction`. An `href` set later to another locale's URL was sent back to the active one.
- **Empty translations** after a client navigation with Svelte's async mode.
- **Scanner:** keys lost through aliases, barrels, `#` imports, comments in import lists, ternaries, optional calls and more.
- **Prerendering** in cookie mode crashed.
- **Cookie mode:** `setLocale()` dropped the cookie's `Secure` flag over https, and hovering a preloaded `?lang=fr` link saved its language. A switch made while a page was loading left that page in the old language.
- **`setLocale()` did nothing on 404 pages** for URLs no route matches.
- **Messages:** a parameter used only in a branch that isn't shown was reported as missing. A missing or `null` date showed 1970. Inherited messages now format with the variant's own rules.
- **SEO URLs** carried the `#hash`, and the request's port in domain mode. `hreflang` and `<html lang>` are always valid language tags.
- **HTML rewrite:** text inside other attributes, scripts and comments was rewritten. It now agrees with browsers' own parsing.
- **Development:** locale edits and new keys show up without a restart, and scoping also applies when the library is installed from npm and an adapter pre-bundles server dependencies.

### Performance and memory

- An unfinished or misspelt key no longer slows down type checking: 17.9 s to 0.7 s with 10 locales and 200 typed messages.
- Each key ships once: a complete locale no longer comes with the whole default one. Pages for unmatched URLs ship only what they use.
- The link rewrite is linear on any input. Hostile markup in a `{@html}` could hold the server for seconds.
- Compiled messages take 60% less memory. The pruned dictionaries a server keeps are bounded.
- In development, saving a file scans that file instead of the whole app.
