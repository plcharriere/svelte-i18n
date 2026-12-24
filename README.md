# svelte-i18n

Typed, ICU-aware, SSR-safe i18n for **SvelteKit 3 + Svelte 5** with per-route scoping. [Live demo](https://svelte-i18n.plcharriere.workers.dev).

```ts
t('cart.items', { count: 2 });   // ✅ typed from the schema
t('cart.items', { count: '2' }); // ❌ count: number
t('car.items');                  // ❌ autocomplete catches the typo
```

## Install

```sh
npm install @plcharriere/svelte-i18n
```

```sh
pnpm add @plcharriere/svelte-i18n
```

```sh
yarn add @plcharriere/svelte-i18n
```

```sh
bun add @plcharriere/svelte-i18n
```

Requires SvelteKit 3 and Svelte 5.57.1 or later (and so Node 22.17 or later). For SvelteKit 2, use version 0.2.9.

## Usage

### 1. Write a locale file

```ts
// src/locales/en.ts
import { schema, typed } from '@plcharriere/svelte-i18n';

export default schema({
  nav: { home: 'Home', about: 'About' },
  cart: {
    items: typed<{ count: number }>(
      '{count, plural, one {# item} other {# items}}'
    )
  }
});
```

Write one file per locale: here `en.ts`, `fr.ts`, `en-GB.ts` and `ar.ts`, all with the same keys. A variant such as `en-GB` only needs the texts that differ from its parent's: `export default schema({ nav: { about: 'About us' } })`, or even `schema({})`.

### 2. Register your locales

```ts
// src/i18n.ts
import { createI18n } from '@plcharriere/svelte-i18n';

export const {
  t,
  T,
  translator,
  setLocale,
  getCurrentLocale,
  getDefaultLocale,
  getLocales,
  localizeHref,
  goto,
  isLoadingLocale,
  getLoadingLocale
} = createI18n({
  mode: 'path',
  defaultLocale: 'en',
  locales: {
    en: {
      label: 'English',
      nativeLabel: 'English',
      load: () => import('./locales/en')
    },
    fr: {
      label: 'French',
      nativeLabel: 'Français',
      load: () => import('./locales/fr')
    },
    'en-GB': {
      label: 'English (UK)',
      nativeLabel: 'English (UK)',
      parent: 'en',
      load: () => import('./locales/en-GB')
    },
    ar: {
      label: 'Arabic',
      nativeLabel: 'العربية',
      rtl: true,
      load: () => import('./locales/ar')
    }
  }
});
```

`createI18n()` returns the typed locale bundle: `t`, `T` and `translator` (typed against your schema), and `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `localizeHref`, `goto`, `isLoadingLocale`, `getLoadingLocale` — all typed against the locale codes you configured. `getSeoLinks` is schema-agnostic and imported directly from the package.

Each helper is also re-exported from `@plcharriere/svelte-i18n` directly with loose `string` typing — handy if you don't need strict type-checking on locale codes:

```ts
// Typed (recommended) — destructured from createI18n
import { setLocale } from './i18n';
setLocale('xx'); // ❌ TS error: not in your locales

// Untyped (escape hatch)
import { setLocale } from '@plcharriere/svelte-i18n';
setLocale('xx'); // ✓ compiles; no-op + warn at runtime
```

### 3. Wire SvelteKit

```ts
// src/hooks.server.ts
import './i18n';
import { createI18nHandle } from '@plcharriere/svelte-i18n/server';

export const handle = createI18nHandle();
```

```ts
// src/hooks.ts — path mode only
import './i18n';
import { createI18nReroute } from '@plcharriere/svelte-i18n';

export const reroute = createI18nReroute();
```

```html
<!-- src/app.html -->
<!doctype html>
<html lang="%locale%" dir="%dir%">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<meta name="text-scale" content="scale" />
		%sveltekit.head%
	</head>
	<body data-sveltekit-preload-data="hover">
		<div style="display: contents">%sveltekit.body%</div>
	</body>
</html>
```

```ts
// src/app.d.ts
import type { I18nLocals } from '@plcharriere/svelte-i18n/server';

declare global {
  namespace App {
    interface Locals {
      i18n: I18nLocals;
    }
  }
}

export {};
```

```ts
// src/routes/+layout.server.ts
import { getI18nPageData } from '@plcharriere/svelte-i18n/server';

export const load = (event) => ({ i18n: getI18nPageData(event) });
```

`getI18nPageData` hands `<I18n />` the locale, the route's dictionaries and the SEO links. Return your own data next to it as usual.

```svelte
<!-- src/routes/+layout.svelte -->
<script>
  import { I18n } from '@plcharriere/svelte-i18n';
  import { t, setLocale, getLocales } from '../i18n';

  let { children } = $props();
</script>

<I18n />

<a href="/">{t('nav.home')}</a>

{#each getLocales() as locale (locale.code)}
  <button onclick={() => setLocale(locale.code)}>{locale.nativeLabel}</button>
{/each}

{@render children()}
```

Done. `/` renders English, `/fr` renders French, `setLocale('fr')` client-navigates, `<html lang dir>` tracks the active locale.

## Features

- **Typed keys + params**, merged across every locale.
- **Links, bold and components in messages**, with `<T>`: `I accept the <terms>terms</terms>`. Safe: a message can't bring its own HTML.
- **Three routing modes** — `path` / `cookie` / `domain`.
- **Locale variants** — `en-GB → en → default`, partial dictionaries supported. Inherited messages format with the variant's own plural, number and date rules (an `en-GB` page shows `5 Nov 2026`). A cross-language fallback to the default locale keeps the default's rules.
- **Full ICU** — plural, select, selectordinal, number / date / currency formats via `intl-messageformat`.
- **Per-route dictionary scoping** — optional Vite plugin ships only the keys each page actually uses. Landing visitors don't download admin strings. No namespaces, no opt-in lists.
- **Checked translations** — the build lists missing texts, broken messages and misspelt params.
- **SSR-safe** — concurrent requests can't leak locales into each other.
- **SEO** — canonical + hreflang + x-default, one URL per page.
- **`<html lang dir>`** tracks the active locale, on the server and client.
- **Hot-swap locales in dev** — edit a string in `fr.ts` and every visible translation updates in place. No reload, no state loss.

## API

| Export | Purpose |
| --- | --- |
| `createI18n(config)` | Setup. Returns the typed bundle (`t`, `T`, `translator`, `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `localizeHref`, `goto`, `isLoadingLocale`, `getLoadingLocale`). |
| `t(key, params?)` | Typed translator. |
| `<T key params?>` | `t()` for messages that hold links, bold or components. See [Links and formatting in messages](#links-and-formatting-in-messages). |
| `translator(data)` | A `t()` for universal loads (`+page.ts`, `+layout.ts`): `const t = translator(await parent())`. See [Universal loads](#universal-loads). |
| `localizeHref(href, locale?)` | The URL of an app path in a locale (default: the active one): `/fr/about` in path mode (`/en/about` for the default locale from another one), `/about?lang=fr` in cookie mode, `//example.fr/about` in domain mode. For `window.open()`, links outside the markup, links to another locale, and `fetch()` (see [Endpoints](#path)). Takes what SvelteKit's `resolve()` returns, on the server too. |
| `goto(url, options?)` | SvelteKit's `goto()`, staying in the active locale in path mode: `goto('/cart')` on `/fr/…` goes to `/fr/cart`. Use it instead of the one from `$app/navigation`. |
| `setLocale(code)` | Switch locale, per-mode side effects. |
| `getCurrentLocale()` | Active locale metadata. |
| `getDefaultLocale()` | Default locale metadata (the one configured via `defaultLocale`). |
| `getLocales()` | All configured locales. |
| `isLoadingLocale(code?)` | Reactive: `true` while a `setLocale` is in flight. With `code`, only `true` while switching to that specific locale. |
| `getLoadingLocale()` | Reactive: the locale currently being switched to, or `undefined`. |
| `getSeoLinks({ url?, locale? })` | Canonical / alternates / xDefault. On by default; pass `seo: false` in `createI18n` to disable, or `seo: { origin, keepParams }` (see [Config options](#config-options)). |
| `getRequestLocale(event)` | The locale code of a request, for server code that has the `event` (endpoints, actions, other handles). In path mode it's the one the request's own URL names. |
| `<I18n />` | Mount once in root layout. |
| `schema()` / `typed<T>()` | Locale-file authoring. |
| `loadDictionary(code)` / `loadChain(code)` | Advanced: load a locale's dictionary (or its whole fallback chain) into the cache ahead of time, on the server. In the browser, with the Vite plugin, they need [`clientLocales: true`](#per-route-scoping). |
| `getCachedDictionary(code)` / `primeDictionary(code, dict)` | Advanced: read or seed that cache, e.g. in tests. Pages in the browser don't use it: they read the dictionaries in their own data. |

The locale helpers (`setLocale` and friends) are re-exported standalone from `@plcharriere/svelte-i18n` with loose `string` typing — use those if you don't need locale-code type-checking.

Server entry (`@plcharriere/svelte-i18n/server`):

| Export | Purpose |
| --- | --- |
| `createI18nHandle({ keyManifest? })` | The handle of `hooks.server.ts`. |
| `getI18nPageData(event)` | The data of the root `+layout.server.ts` load. |
| `withLocale(code, run)` | Run code in another locale than the visitor's. See [Another reader's language](#another-readers-language). |

Testing entry (`@plcharriere/svelte-i18n/testing`): `setTestLocale(code)`. See [Tests](#tests).

Vite entry (`@plcharriere/svelte-i18n/vite`): `svelteI18n({ routesDir?, localesDir?, aliases?, clientLocales?, localeAssets?, check? })` — see [Per-route scoping](#per-route-scoping), [Texts in static files](#texts-in-static-files) and [Checking the translations](#checking-the-translations).

## Links and formatting in messages

A sentence with a link in it is one message: cut in pieces, it can't be translated well. Mark the link with a tag, and say in the page what the tag is:

```ts
// src/locales/en.ts
signup: {
  terms: typed<{ count: number }>(
    'Accept the <terms>terms of sale</terms> to order <b>{count, plural, one {# item} other {# items}}</b>.'
  )
}
```

```svelte
<script>
  import { T } from '../i18n';
</script>

<T key="signup.terms" params={{ count: 2 }}>
  {#snippet terms(content)}<a href="/terms">{@render content()}</a>{/snippet}
</T>
```

- Each `<tag>` is shown by the snippet of the same name, which receives what's inside. Translators can move tags around, nest them, and put them inside a plural.
- `<b>`, `<i>`, `<strong>`, `<em>` and `<br>` need no snippet. A snippet with that name replaces them.
- A tag can be empty: `Click <icon/> to save`, with `{#snippet icon()}<SaveIcon />{/snippet}`.
- **No HTML gets in.** Any other tag needs a snippet of the page (without one, its text is shown, with a warning), a tag with attributes is refused, and params are always shown as text.
- Give tags names a snippet can have (`<myLink>`, not `<my-link>`), other than `key` and `params`.
- Svelte's scoped styles don't reach the built-in `<b>`: use `:global(b)`, or a snippet.
- `t()` shows tags as they're written. To show a `<b>` as text with `<T>`, quote it: `'<b>'`.
- A message whose tags can't be read (one left open, or with attributes) is shown as plain text, and the build reports it.

## Routing modes

Pick how the active locale is determined on each request. Set via `mode` on `createI18n()`.

### `path`

The locale is the first URL segment: `/en/about`, `/fr/about`. The default language can optionally be served unprefixed (`/about`).

- **Best for:** SEO-critical sites — each translation has a distinct, crawlable URL.
- **Switching:** `setLocale('fr')` client-navigates to the equivalent `/fr/...` URL: no full reload, and the scroll position and focus are kept.
- **Internal links:** write `<a href="/about">` as-is. The library rewrites unprefixed internal `<a>` hrefs, `<form action>`s and buttons' `formaction`s to carry the active locale — in the SSR HTML, and in the DOM after a client-side switch and as links are rendered or updated (`{#if}` blocks, lists, reactive hrefs). So crawlers, hover previews, copy-link, middle-click and SvelteKit's preloading all see `/fr/about`, and a click keeps its `data-sveltekit-*` options. Default-locale pages stay unprefixed. Rewritten elements get a `data-i18n-href` / `data-i18n-action` / `data-i18n-formaction` attribute holding the original value.
  - Links that already name a locale (`<a href="/es/about">` in a language switcher) are left alone. To link to the default locale from another one, name it too: `localizeHref('/about', 'en')` gives `/en/about`, which redirects to `/about` (unless `defaultLocalePath` is `'404'`; then switch with `setLocale`).
  - So are anchors with `download` or `rel="external"`: they point at static files or other apps, which no locale prefix serves.
  - Other tags (`<link>`, `<area>`…) are never touched, nor is an `<a>` written inside a `<script>`, a `<style>`, a `<textarea>` or a comment.
- **Redirects:** `redirect(303, '/login')`, or `redirect(303, resolve('/login'))`, from a load, action or endpoint on `/fr/account` lands on `/fr/login`. This covers page responses as well as the JSON redirects SvelteKit sends for client navigations and enhanced forms. Redirects to other origins, or to a path that already names a locale, are kept as-is.
- **Remote functions:** a `command` or `form` runs in the locale of the page that called it. A `query` doesn't carry its page's URL, so its locale is read from the `Referer` header, and it runs in the default locale when the browser sends none (`Referrer-Policy: no-referrer`). When a query's result depends on the locale, pass the locale as an argument (`getPosts(getCurrentLocale().code)`): that also keeps the results of two locales apart in the browser's cache. A `redirect()` thrown by a remote function is followed in the browser like a `goto('/x')` (see below); to keep the refresh SvelteKit does after a form, localize it on the server: `redirect(303, localizeHref('/login'))`.
- **Programmatic navigation:** use the `goto` that `createI18n()` returns. It is SvelteKit's, with the URL localized first: options, the promise and `beforeNavigate` callbacks work as usual.
  - SvelteKit's own `goto('/x')`, from `$app/navigation`, is still caught and issued again as `/fr/x`, but without its options (`replace`, `reset`, `refreshAll`, `state`), and `await goto('/x')` resolves before the navigation. **While another navigation is in progress it isn't caught at all and lands in the default locale**, as in a search box that calls `goto` on each keystroke. A message in development points these calls out.
  - Link clicks and shallow navigations aren't re-issued: links are already localized, so an unprefixed one is meant that way.
- **Endpoints:** a request runs in the locale its own URL names, so `fetch('/api/posts')` from `/fr/blog` runs in the default locale. When the answer depends on it, name it: `fetch(localizeHref('/api/posts'))`. The page isn't guessed from `Referer`: one URL would give different answers, which shared caches would mix up.
- **Prerendering:** set SvelteKit's [`paths.origin`](https://svelte.dev/docs/kit/configuration#paths) to the site's URL. Canonical and hreflang URLs then take it, and SvelteKit's crawler finds the translated pages through the hreflang links. It doesn't follow them to another origin (`seo.origin` alone), and there are none with `seo: false`: list the pages in `prerender.entries` then (`'/fr/about'`…). A translated page that isn't generated is served as the prerendered default-locale one.
- **Locale roots** are `/fr`, not `/fr/`, matching SvelteKit's default `trailingSlash: 'never'`. On a site using `trailingSlash = 'always'`, SSR links to `/fr` get one 308 to `/fr/`. SEO links built for a request to `/fr/` keep the slash.
- **Back/forward** follows the history entry: going back from `/fr/cart` to `/cart` lands on the default-locale page.
- **`paths.base`:** the locale goes after the base: `/app/fr/about`. Nothing to configure: the library reads the base from SvelteKit. Build links as SvelteKit requires under a base, with `resolve('/about')`, and they're localized like any other. That includes the relative `../about` that `resolve()` renders on the server by default. `localizeHref()` and `goto()` take the full path, base included: `goto(resolve('/x'))`. Paths outside the base are left alone.
- **Default-locale prefix (`/en/...` when default is `en`):** controlled by `defaultLocalePath`:
  - `'redirect'` (default) — 301 from `/en/about` to `/about` so there's one canonical URL per page.
  - `'allow'` — both `/about` and `/en/about` render. Two URLs serve the same content.
  - `'404'` — `/en/about` returns Not Found. Strictest canonical.

  Note: SvelteKit's per-route `trailingSlash` policy runs *before* this redirect, so visiting `/en` (no trailing slash) on a route configured with `trailingSlash = 'always'` will hit two redirects: SvelteKit's 308 to `/en/`, then our 301 to `/`. Either accept the cascade or set `trailingSlash = 'ignore'`.

### `cookie`

URLs stay the same across locales (`/about`). The active locale is read from a cookie (`locale` by default), with `?lang=xx` as a one-shot override that also writes the cookie. A link to `/about?lang=fr` writes it when it's followed, not when it's only hovered and preloaded.

- **Best for:** apps where URL stability matters (auth flows, shared links, deep-linked state) and SEO per-language isn't a priority.
- **Switching:** `setLocale('fr')` writes the cookie and re-runs server loads in the new locale. The page switches when the new locale's data arrives, so there's no flash of fallback text.
- **First visit:** without a cookie, visitors get the default locale. With `detectLocale: true`, they get the one their browser asks for (`Accept-Language`): `fr-CH` finds `fr`, `pt-PT` finds `pt-BR`, and a language you don't have gives the default. The guess sets no cookie, so the site follows the browser until `setLocale()` or `?lang=` makes a choice, which then always wins. The other modes ignore it: there, the URL decides.
- **The cookie** lasts a year, is sent to the whole origin and is `SameSite=Lax`, and `Secure` over https. Change that with `cookieOptions`: `{ path: '/app' }` for an app under `paths.base`, `{ domain: 'example.com' }` to share the choice with subdomains, `{ sameSite: 'none' }` for a site shown in another site's frame. On a live site, use a new `cookieName` when you change `path` or `domain`: the old cookie would stay next to the new one.
- **Caching:** pages are sent with `Vary: Cookie`, since one URL has a page per locale, and with `Accept-Language` too under `detectLocale`.
- **Cross-tab sync:** when a tab calls `setLocale`, every other tab on the same origin updates automatically via `BroadcastChannel`. Toggle with `syncTabs: false`; rename the channel with `syncChannel: 'my-app'` if you need to isolate from another app sharing the origin.

### `domain`

The locale is picked by `event.url.host`. Each language declares one or more `domains: ['example.fr', 'fr.example.com']`: hosts, without `https://` or a path, and with the port when it isn't the default one (`'example.fr:8443'`). Anything else throws at setup.

- **Best for:** multi-region deployments where each language lives on its own domain or subdomain.
- **Switching:** `setLocale('fr')` navigates to the configured domain for `fr`, unless the current host is already one of its domains. Unmapped hosts fall back to the default (or 404, see `domainFallback`).
- **On your machine**, each locale is at `<code>.localhost`: `fr.localhost:5173` is French, in development and in preview, with nothing to configure. `setLocale()` and `localizeHref()` stay there instead of going to the real domains. If a browser can't open such an address, add `127.0.0.1 fr.localhost` to your `/etc/hosts`.
- **Variants:** a variant without its own `domains` inherits its parent's list. A host belongs to the locale that declares it (e.g. `en` over an `en-GB` that inherited it), whatever the declaration order. A variant with no domain of its own gets no hreflang alternate, and `setLocale()` to it warns and does nothing.

## Config options

```ts
createI18n({
  mode: 'path',                  // 'path' | 'cookie' | 'domain' (defaults to 'path')
  defaultLocale: 'en',           // one of the codes in `locales` (type-checked)
  defaultLocalePath: 'redirect', // 'redirect' | 'allow' | '404' — what to do with `/en/...` (path mode)
  locales: { ... },              // a `parent` must name another code in `locales`

  strict: false,             // throw instead of warn on missing keys / params / fallbacks
  cookieName: 'locale',      // cookie mode only
  cookieOptions: {},         // cookie mode only — { path, domain, sameSite, maxAge }, see `cookie` above
  detectLocale: false,       // cookie mode only — `true`: first visits use the browser's language
  domainFallback: 'default', // 'default' | '404' (domain mode)
  seo: true,                 // `false` to suppress getSeoLinks() output, or options:
                             // { origin: 'https://example.com', keepParams: ['page'] }
  timeZone: 'Europe/Paris',  // for dates in messages; default: each machine's own
  warnings: true,            // pass `false` to silence diagnostics, in development and production
                             // (strict still throws); each kind is reported once per key, capped at
                             // 1,000 keys per process

  // cookie mode only — cross-tab locale sync via BroadcastChannel
  syncTabs: true,            // disable with `false`
  syncChannel: 'svelte-i18n' // override if multiple apps share the origin
});
```

- **`seo.origin`**: the public origin for canonical and hreflang URLs. By default it's the request's, which is wrong behind a proxy that doesn't pass the public host, and on preview deployments. For prerendered pages, set SvelteKit's `paths.origin` instead (see [Prerendering](#path)). In domain mode only the protocol is used.
- **`seo.keepParams`**: query parameters that make a different page. The others are dropped from SEO URLs, so without `['page']` a `/blog?page=2` declares `/blog` as its canonical page.
- **`timeZone`**: without it, a date near midnight can change when the page hydrates: the server formats it in its own zone, and the browser in the visitor's.

`createI18n()` configures the whole process: call it once. A second call replaces the first one's configuration.

## Per-route scoping

By default every visitor receives the full dictionary for the active locale plus its fallback chain. For a marketing + app + admin codebase that's wasteful — visitors to `/` don't need the admin strings, and ungated copy shouldn't leak via view-source.

Opt into per-route pruning by adding the Vite plugin:

```ts
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteI18n } from '@plcharriere/svelte-i18n/vite';

export default {
  plugins: [svelteI18n(), sveltekit()]
};
```

If your folders differ from SvelteKit's `src/routes` and from `src/locales`, pass `svelteI18n({ routesDir, localesDir })`. That's it. Your existing `hooks.server.ts` stays exactly as it was — `createI18nHandle()` with no arguments picks up the per-route manifest automatically.

**What you get:** `/cart` only ships `cart.*`, `nav.*`, `common.*`, `profile.*`, plus the root layout's `home.tagline`. Zero bytes from `admin`, the rest of `home`, `seo`, etc.

**The rest isn't public either.** The `load: () => import('./locales/fr')` of your config would make each full locale file a public file of the browser build. The plugin leaves out those imported by the file that calls `createI18n()`, so a text no page uses can't be fetched; a build warning tells if it found none. If browser code calls `loadDictionary()` or `loadChain()`, which fail without them, keep them with `svelteI18n({ clientLocales: true })`. Without the plugin, every text is public.

### Texts in static files

The server build holds every locale file, each loaded the first time its locale is needed. With `localeAssets`, their texts become JSON files among the app's static files instead, and the server reads them from there:

```ts
svelteI18n({ localeAssets: true })
```

Your config and your types don't change, and pages get the same texts. It's for translations too large for a platform's limit on server code, which few apps reach: a Cloudflare Worker can weigh [64 MiB](https://developers.cloudflare.com/workers/platform/limits/#worker-size), room for over a million short texts.

- **The full locale files become public**, unused texts included. Their URLs hold a hash and appear in no page, but whoever has one can read the file.
- Each server instance reads a locale once, on the first request that needs it. The texts still ship with the app: changing one means deploying again.
- Locale files run during the build. They can import your own files and npm packages, and use `import.meta.env` and Vite's `define`, but not SvelteKit's modules (`$app/…`, `$env/…`) nor files another Vite plugin handles (YAML…): the build stops and names the file.
- On Cloudflare, static files can only be read while answering a request, so don't call `loadDictionary()` or `loadChain()` in the `init` hook: every page would fail.
- The adapter must support SvelteKit's [`read()`](https://svelte.dev/docs/kit/$app-server#read). In development, nothing changes.

### What each page ships

**Each text travels once.** The first page brings its own texts and those of its layouts. The browser keeps the layouts' texts, and tells the server so with each navigation, which then only brings the new page's own. Switching language, or deploying new texts, sends them again. This needs no setup, and works without the plugin too: the full dictionary is then sent once instead of with each page. In development, every navigation brings everything.

In the page data, `page.data.i18n.dictionaries` holds the page's own texts and `shared` those of its layouts, as `{ id, dictionaries? }`: without `dictionaries` when the browser had them.

**Unmatched URLs** (404) ship what the root layout and root `+error.svelte` use. A route that needs every key, and any route without the plugin, gets each key once: a complete `fr` ships no English.

**Each full page load brings the layouts' texts again,** in the page itself: a browser that opens a link, or reloads, has nothing yet. If your layouts have thousands of texts, that's the size to watch.

**Keep the layout load navigation-aware:** each route's keys reach the browser through the root `+layout.server.ts` load, which SvelteKit only runs again if something it read has changed. `getI18nPageData(event)` reads what counts: the route, its params, `?lang=` and `seo.keepParams`. So a change of the query alone (`?sort=price`) asks the server for nothing, except in path mode, where it has to read the whole URL. If you build the data yourself from `locals.i18n`, read `url` (`getSeoLinks({ url })` does, even with `seo: false`). Otherwise the browser keeps the first route's keys.

**Check that your host compresses page data.** When a load streams a promise, SvelteKit answers navigations with the type `text/sveltekit-data`, which hosts may not know: it isn't in [Cloudflare's default list](https://developers.cloudflare.com/speed/optimization/content/compression/), where a Compression Rule can add it. Uncompressed, texts take about three times the size.

**What's scanned:** for each route, its `+page.svelte`, every `+layout.svelte` (including `+layout@….svelte` resets) and `+error.svelte` above it, their universal loads (`+page.ts`, `+layout.ts`), plus everything they import. That covers static and side-effect imports, `export … from` barrels, dynamic `import()` (in scripts and in markup), `.js` specifiers that point at `.ts` files, root-relative `/src/…` imports, `#lib` and the other subpath imports in your `package.json`, and any `alias` entries. `import.meta.glob`, and an `import()` whose module isn't a plain string, aren't expanded: routes that use them ship full dictionaries, with a build warning. Importing from a barrel (`import { Button } from '#lib'`) brings the keys of everything it exports: import components from their own files to keep routes small. Server loads (`+page.server.ts`…) and remote functions (`*.remote.ts`) aren't scanned: they translate against the full dictionary on the server. Neither are the locale files themselves.

Calls are found through `t`, a member call (`i18n.t(…)`), a `translator()` (`const t = translator(…)`), and any name `t` or `translator` is given anywhere in the app: an import alias (`import { t as tr }`), another variable (`const tr = t`), a renamed re-export (`export { t as tr } from './i18n'`) or a renamed destructuring (`export const { t: translate } = createI18n(…)` in `src/i18n.ts`, called as `translate(…)` elsewhere). What ships depends on the key:

| Call | Ships |
| --- | --- |
| `t('cart.title')`, `t("…")`, ``t(`…`)``, `t('cart.title' as Key)` | that key |
| `t(ok ? 'a.yes' : 'a.no')` | both keys |
| ``t(`errors.${code}`)``, `t('errors.' + code)` | every key under `errors.` |
| `t(key)`, anything else that isn't a plain string | full dictionaries for every route that renders it, with a build warning pointing at the call |
| `t` passed on instead of called: `keys.map(t)`, `menu(t)`, `<Child {t} />` | the same |

`<T>` follows the same rules through its `key`: `<T key="cart.title">`, `key={ok ? 'a.yes' : 'a.no'}`, `key="errors.{code}"`. A `{...spread}` can hold any key, so it counts as one the scanner can't read.

A key the scanner can't read never goes missing in the browser: its routes just aren't pruned. Prefer literals or a static prefix to keep them small.

**Dev HMR:** edit a locale file, or start using a new key in a component, and the page refetches its data: the new text shows up without a reload, and component state is kept.

## Checking the translations

With the Vite plugin, each build compares your locales with the default one:

```
[svelte-i18n] Translations to check in src/i18n.ts:
  fr: 9 of 98 texts missing, shown in en: nav.cart, seo.* (8)
  fr: 1 text that en doesn't have: nav.crat
  fr: cart.items uses {nombre}, which en doesn't, and not {count}
  fr: signup.terms uses <termes>, which en doesn't, and not <terms>
  es: cart.total can't be read (MALFORMED_ARGUMENT), so it shows nothing: {count, plural, one {# artículo …
  pt: modal.body leaves out {name}
```

- By default it only reports. `svelteI18n({ check: 'error' })` makes the build fail, for example in CI; `check: false` turns it off. A text that only leaves out a param or a tag never fails a build: it can be meant.
- A variant can miss texts, since it shows its parent's. A locale can use a param of its own if its `typed<{ … }>()` declares it: `t()` then requires it.
- Tags are compared in the messages that `<T>` shows.
- It also lists the `t()` calls that run only once and keep their first language (see [the gotcha](#gotcha-reactivity)), in development too. They never fail a build, and `check: false` hides them.
- The check runs the file that calls `createI18n()` and your locale files. Where those import SvelteKit's modules (`$app/…`, `$env/…`), they get `undefined`.

## Universal loads

Universal loads (`+page.ts`, `+layout.ts`) run in the browser before `<I18n />` has the new page's locale and dictionaries, so the global `t()` would answer with the previous page's text. Translate them through `translator()`, bound to the page's i18n data:

```ts
// src/routes/cart/+page.ts
import { translator } from '../../i18n';

export const load = async ({ parent }) => {
  const t = translator(await parent());
  return { heading: t('cart.title') };
};
```

In the root `+layout.ts`, pass its `data` instead: `translator(data)`. A locale switch re-runs the load (new URL, or invalidation in cookie mode), so the result stays current. Server loads can call `t()` directly.

A `redirect()` thrown by a universal load during a client navigation is followed by SvelteKit directly, so the library can't localize it. In path mode, localize it yourself: `redirect(307, localizeHref('/login'))`. Server loads, actions and endpoints are localized for you.

## Another reader's language

On the server, `t()` speaks the visitor's language. For an e-mail to someone else, or a job with no visitor at all, `withLocale()` runs code in the language you give:

```ts
import { withLocale } from '@plcharriere/svelte-i18n/server';

const subject = await withLocale(member.locale, () => t('invite.subject', { team }));
```

It loads that locale's texts, and `localizeHref()` and `getCurrentLocale()` follow it too, across `await`s. A locale your app doesn't have gives the default one, with a warning.

## Tests

Without a page or a request, `t()` gives the default locale. `setTestLocale()` picks another, for components and server code alike, until the next call:

```ts
import '../src/i18n'; // the file that calls createI18n()
import { setTestLocale } from '@plcharriere/svelte-i18n/testing';

beforeAll(() => setTestLocale('fr'));
```

It loads the locale's texts, so await it the first time. After that, it applies at once. A component that's already mounted follows the change.

## Gotcha: reactivity

`t()` is reactive only if you don't capture it.

```svelte
<!-- ❌ stays in initial locale forever -->
<script>
  const label = t('cart.addToCart');
</script>

<!-- ✅ updates on locale change -->
<script>
  const label = $derived(t('cart.addToCart'));
</script>

<!-- ✅ inline is already reactive -->
<button>{t('cart.addToCart')}</button>
```

Neither Svelte nor TypeScript warns about the first form. The Vite plugin does, in development and at the end of a build, with the file and line.

Outside a component's instance script (in a `.ts` file, or in `<script module>`), a captured text is worse: the server runs that line once, for everyone. The text stays in the language of the first visitor who needed it, or in the default one, whatever the others use. Make it a function, called where the text is shown:

```ts
// ❌ one language for every visitor
export const columns = [{ id: 'name', label: t('users.name') }];

// ✅ the visitor's language
export const columns = () => [{ id: 'name', label: t('users.name') }];

// ✅ too, and the code that uses it doesn't change
export const columns = [{ id: 'name', get label() { return t('users.name'); } }];
```

With a getter, read it late too: `{ ...column }` or `const { label } = column` in a file's top level takes the text once and for all, and the plugin can't see it.

## Details

See [`SPECS.md`](https://github.com/plcharriere/svelte-i18n/blob/main/SPECS.md) for the full specification — requirements, config options and warning codes — and [`CHANGELOG.md`](https://github.com/plcharriere/svelte-i18n/blob/main/CHANGELOG.md) for what changed and how to upgrade.

## License

MIT
