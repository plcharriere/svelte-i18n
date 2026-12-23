# svelte-i18n

Typed, ICU-aware, SSR-safe i18n for **SvelteKit 3 + Svelte 5** with per-route scoping.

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

### 2. Register your locales

```ts
// src/i18n.ts
import { createI18n } from '@plcharriere/svelte-i18n';

export const {
  t,
  setLocale,
  getCurrentLocale,
  getDefaultLocale,
  getLocales,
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

`createI18n()` returns the typed locale bundle: `t` and `translator` (typed against your schema), and `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `localizeHref`, `isLoadingLocale`, `getLoadingLocale` — all typed against the locale codes you configured. `getSeoLinks` is schema-agnostic and imported directly from the package.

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
</script>

<I18n />

<a href="/">{t('nav.home')}</a>

{#each getLocales() as locale (locale.code)}
  <button onclick={() => setLocale(locale.code)}>{locale.nativeLabel}</button>
{/each}
```

Done. `/` renders English, `/fr` renders French, `setLocale('fr')` client-navigates, `<html lang dir>` tracks the active locale.

## Features

- **Typed keys + params**, merged across every locale.
- **Three routing modes** — `path` / `cookie` / `domain`.
- **Locale variants** — `en-GB → en → default`, partial dictionaries supported. Inherited messages format with the variant's own plural, number and date rules (an `en-GB` page shows `5 Nov 2026`). A cross-language fallback to the default locale keeps the default's rules.
- **Full ICU** — plural, select, selectordinal, number / date / currency formats via `intl-messageformat`.
- **Per-route dictionary scoping** — optional Vite plugin ships only the keys each page actually uses. Landing visitors don't download admin strings. No namespaces, no opt-in lists.
- **SSR-safe** — concurrent requests can't leak locales into each other.
- **SEO** — canonical + hreflang + x-default, one URL per page.
- **`<html lang dir>`** tracks the active locale, on the server and client.
- **Hot-swap locales in dev** — edit a string in `fr.ts` and every visible translation updates in place. No reload, no state loss.

## API

| Export | Purpose |
| --- | --- |
| `createI18n(config)` | Setup. Returns the typed bundle (`t`, `translator`, `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `localizeHref`, `isLoadingLocale`, `getLoadingLocale`). |
| `t(key, params?)` | Typed translator. |
| `translator(data)` | A `t()` for universal loads (`+page.ts`, `+layout.ts`): `const t = translator(await parent())`. See [Universal loads](#universal-loads). |
| `localizeHref(href, locale?)` | The URL of an app path in a locale (default: the active one): `/fr/about` in path mode (`/en/about` for the default locale from another one), `/about?lang=fr` in cookie mode, `//example.fr/about` in domain mode. For `goto()`, `window.open()`, links outside the markup, and links to another locale. |
| `setLocale(code)` | Switch locale, per-mode side effects. |
| `getCurrentLocale()` | Active locale metadata. |
| `getDefaultLocale()` | Default locale metadata (the one configured via `defaultLocale`). |
| `getLocales()` | All configured locales. |
| `isLoadingLocale(code?)` | Reactive: `true` while a `setLocale` is in flight. With `code`, only `true` while switching to that specific locale. |
| `getLoadingLocale()` | Reactive: the locale currently being switched to, or `undefined`. |
| `getSeoLinks({ url?, locale? })` | Canonical / alternates / xDefault. On by default; pass `seo: false` in `createI18n` to disable. |
| `getRequestLocale(event)` | The locale code of a request, for server code that has the `event` (endpoints, actions, other handles). |
| `<I18n />` | Mount once in root layout. |
| `schema()` / `typed<T>()` | Locale-file authoring. |
| `loadDictionary(code)` / `loadChain(code)` | Advanced: load a locale's dictionary (or its whole fallback chain) into the cache ahead of time. |
| `getCachedDictionary(code)` / `primeDictionary(code, dict)` | Advanced: read or seed the dictionary cache, e.g. in tests. |

The locale helpers (`setLocale` and friends) are re-exported standalone from `@plcharriere/svelte-i18n` with loose `string` typing — use those if you don't need locale-code type-checking.

Server entry (`@plcharriere/svelte-i18n/server`): `createI18nHandle({ keyManifest? })`, and `getI18nPageData(event)` for the root `+layout.server.ts` load.

Vite entry (`@plcharriere/svelte-i18n/vite`): `svelteI18n()` — see [Per-route scoping](#per-route-scoping).

## Routing modes

Pick how the active locale is determined on each request. Set via `mode` on `createI18n()`.

### `path`

The locale is the first URL segment: `/en/about`, `/fr/about`. The default language can optionally be served unprefixed (`/about`).

- **Best for:** SEO-critical sites — each translation has a distinct, crawlable URL.
- **Switching:** `setLocale('fr')` client-navigates to the equivalent `/fr/...` URL, no full reload.
- **Internal links:** write `<a href="/about">` as-is. The library rewrites unprefixed internal `<a>` hrefs and `<form action>`s to carry the active locale — in the SSR HTML, and in the DOM after a client-side switch and as links are rendered or updated (`{#if}` blocks, lists, reactive hrefs). So crawlers, hover previews, copy-link, middle-click and SvelteKit's preloading all see `/fr/about`, and a click keeps its `data-sveltekit-*` options. Default-locale pages stay unprefixed. Rewritten elements get a `data-i18n-href` / `data-i18n-action` attribute holding the original value.
  - Links that already name a locale (`<a href="/es/about">` in a language switcher) are left alone. To link to the default locale from another one, name it too: `localizeHref('/about', 'en')` gives `/en/about`, which redirects to `/about` (unless `defaultLocalePath` is `'404'`; then switch with `setLocale`).
  - So are anchors with `download` or `rel="external"`: they point at static files or other apps, which no locale prefix serves.
  - Other tags (`<link>`, `<area>`…) are never touched, nor is an `<a>` written inside a `<script>`, a `<style>`, a `<textarea>` or a comment.
- **Redirects:** `redirect(303, '/login')` from a load, action or endpoint on `/fr/account` lands on `/fr/login`. This covers page responses as well as the JSON redirects SvelteKit sends for client navigations and enhanced forms. Redirects to other origins, or to a path that already names a locale, are kept as-is.
- **Remote functions:** a `command` or `form` runs in the locale of the page that called it. A `query` doesn't carry its page's URL, so its locale is read from the `Referer` header, and it runs in the default locale when the browser sends none (`Referrer-Policy: no-referrer`). When a query's result depends on the locale, pass the locale as an argument (`getPosts(getCurrentLocale().code)`): that also keeps the results of two locales apart in the browser's cache. A `redirect()` thrown by a remote function is followed in the browser like a `goto('/x')` (see below); to keep the refresh SvelteKit does after a form, localize it on the server: `redirect(303, localizeHref('/login'))`.
- **Programmatic `goto('/x')`:** it's re-issued as `goto('/fr/x')`, but without your options (`replace`, `reset`, `refreshAll`, `state`). SvelteKit doesn't expose those to `beforeNavigate`, and other `beforeNavigate` callbacks see both navigations. When the options matter, localize the URL yourself: `goto(localizeHref('/x'), { replace: true })`. Link clicks and shallow navigations aren't re-issued: links are already localized, so an unprefixed one is meant that way.
- **Locale roots** are `/fr`, not `/fr/`, matching SvelteKit's default `trailingSlash: 'never'`. On a site using `trailingSlash = 'always'`, SSR links to `/fr` get one 308 to `/fr/`. SEO links built for a request to `/fr/` keep the slash.
- **Back/forward** follows the history entry: going back from `/fr/cart` to `/cart` lands on the default-locale page.
- **`paths.base`:** the locale goes after the base: `/app/fr/about`. Nothing to configure: the library reads the base from SvelteKit. Build links as SvelteKit requires under a base, with `resolve('/about')`, and they're localized like any other. That includes the relative `../about` that `resolve()` renders on the server by default. `localizeHref()` takes the full path, base included, like `goto` does: `goto(localizeHref(resolve('/x')), opts)`. Paths outside the base are left alone.
- **Default-locale prefix (`/en/...` when default is `en`):** controlled by `defaultLocalePath`:
  - `'redirect'` (default) — 301 from `/en/about` to `/about` so there's one canonical URL per page.
  - `'allow'` — both `/about` and `/en/about` render. Two URLs serve the same content.
  - `'404'` — `/en/about` returns Not Found. Strictest canonical.

  Note: SvelteKit's per-route `trailingSlash` policy runs *before* this redirect, so visiting `/en` (no trailing slash) on a route configured with `trailingSlash = 'always'` will hit two redirects: SvelteKit's 308 to `/en/`, then our 301 to `/`. Either accept the cascade or set `trailingSlash = 'ignore'`.

### `cookie`

URLs stay the same across locales (`/about`). The active locale is read from a cookie (`locale` by default), with `?lang=xx` as a one-shot override that also writes the cookie.

- **Best for:** apps where URL stability matters (auth flows, shared links, deep-linked state) and SEO per-language isn't a priority.
- **Switching:** `setLocale('fr')` writes the cookie and re-runs server loads in the new locale. The page switches when the new locale's data arrives, so there's no flash of fallback text.
- **Cross-tab sync:** when a tab calls `setLocale`, every other tab on the same origin updates automatically via `BroadcastChannel`. Toggle with `syncTabs: false`; rename the channel with `syncChannel: 'my-app'` if you need to isolate from another app sharing the origin.

### `domain`

The locale is picked by `event.url.host`. Each language declares one or more `domains: ['example.fr', 'fr.example.com']`.

- **Best for:** multi-region deployments where each language lives on its own domain or subdomain.
- **Switching:** `setLocale('fr')` navigates to the configured domain for `fr`, unless the current host is already one of its domains. Unmapped hosts fall back to the default (or 404, see `domainFallback`).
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
  domainFallback: 'default', // 'default' | '404' (domain mode)
  seo: true,                 // pass `false` to suppress getSeoLinks() output
  warnings: true,            // pass `false` to silence dev warnings (strict still throws);
                             // each kind is reported once per key, capped at 1,000 keys per process

  // cookie mode only — cross-tab locale sync via BroadcastChannel
  syncTabs: true,            // disable with `false`
  syncChannel: 'svelte-i18n' // override if multiple apps share the origin
});
```

## Per-route scoping

By default every request ships the full dictionary for the active locale plus its fallback chain. For a marketing + app + admin codebase that's wasteful — visitors to `/` don't need the admin strings, and ungated copy shouldn't leak via view-source.

Opt into per-route pruning by adding the Vite plugin:

```ts
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteI18n } from '@plcharriere/svelte-i18n/vite';

export default {
  plugins: [svelteI18n(), sveltekit()]
};
```

That's it. Your existing `hooks.server.ts` stays exactly as it was — `createI18nHandle()` with no arguments picks up the per-route manifest automatically.

**What you get:** `/cart` only ships `cart.*`, `nav.*`, `common.*`, `profile.*`, plus the root layout's `home.tagline`. Zero bytes from `admin`, the rest of `home`, `seo`, etc.

**Keep the layout load navigation-aware:** each route's keys reach the browser through the root `+layout.server.ts` load, which SvelteKit only re-runs on client navigation if it reads something that changed. `getI18nPageData(event)` reads `url`, so it re-runs. If you build the data yourself from `locals.i18n`, read `url` too (`getSeoLinks({ url })` does, even with `seo: false`). Otherwise the browser keeps the first route's keys.

**What's scanned:** for each route, its `+page.svelte`, every `+layout.svelte` (including `+layout@….svelte` resets) and `+error.svelte` above it, their universal loads (`+page.ts`, `+layout.ts`), plus everything they import. That covers static and side-effect imports, `export … from` barrels, dynamic `import()` (in scripts and in markup), `.js` specifiers that point at `.ts` files, root-relative `/src/…` imports, `#lib` and the other subpath imports in your `package.json`, and any `alias` entries. `import.meta.glob` isn't expanded: routes that use it ship full dictionaries, with a build warning. Server loads (`+page.server.ts`…) and remote functions (`*.remote.ts`) aren't scanned: they translate against the full dictionary on the server. Neither are the locale files themselves.

Calls are found through `t`, a member call (`i18n.t(…)`), a `translator()` (`const t = translator(…)`), and any name `t` or `translator` is given anywhere in the app: an import alias (`import { t as tr }`), a renamed re-export (`export { t as tr } from './i18n'`) or a renamed destructuring (`export const { t: translate } = createI18n(…)` in `src/i18n.ts`, called as `translate(…)` elsewhere). What ships depends on the key:

| Call | Ships |
| --- | --- |
| `t('cart.title')`, `t("…")`, ``t(`…`)``, `t('cart.title' as Key)` | that key |
| ``t(`errors.${code}`)``, `t('errors.' + code)` | every key under `errors.` |
| `t(key)`, `t(ok ? 'a' : 'b')`, anything else that isn't a plain string | full dictionaries for every route that renders it, with a build warning pointing at the call |

A key the scanner can't read never goes missing in the browser: its routes just aren't pruned. Prefer literals or a static prefix to keep them small.

**Dev HMR:** edit a locale file, or start using a new key in a component, and the page refetches its data: the new text shows up without a reload, and component state is kept.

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

Svelte 5 flags the broken pattern with a `state_referenced_locally` warning. Listen to it: wrap in `$derived` or call `t()` inline in the template.

## Details

See [`SPECS.md`](./SPECS.md) for the full specification — requirements, config options and warning codes.

## License

MIT
