# svelte-i18n

Typed, ICU-aware, SSR-safe i18n for **SvelteKit 2 + Svelte 5** with per-route scoping.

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

`createI18n()` returns the typed locale bundle: `t` (typed against your schema), and `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `isLoadingLocale`, `getLoadingLocale` — all typed against the locale codes you configured. `getSeoLinks` is schema-agnostic and imported directly from the package.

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
import { getSeoLinks } from '@plcharriere/svelte-i18n';

export const load = ({ locals, url }) => ({
  i18n: {
    ...locals.i18n,
    seo: getSeoLinks({ url, locale: locals.i18n.locale })
  }
});
```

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
| `createI18n(config)` | Setup. Returns the typed bundle (`t`, `setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`, `isLoadingLocale`, `getLoadingLocale`). |
| `t(key, params?)` | Typed translator. |
| `setLocale(code)` | Switch locale, per-mode side effects. |
| `getCurrentLocale()` | Active locale metadata. |
| `getDefaultLocale()` | Default locale metadata (the one configured via `defaultLocale`). |
| `getLocales()` | All configured locales. |
| `isLoadingLocale(code?)` | Reactive: `true` while a `setLocale` is in flight. With `code`, only `true` while switching to that specific locale. |
| `getLoadingLocale()` | Reactive: the locale currently being switched to, or `undefined`. |
| `getSeoLinks({ url?, locale? })` | Canonical / alternates / xDefault. On by default; pass `seo: false` in `createI18n` to disable. |
| `<I18n />` | Mount once in root layout. |
| `schema()` / `typed<T>()` | Locale-file authoring. |

The locale helpers (`setLocale` and friends) are re-exported standalone from `@plcharriere/svelte-i18n` with loose `string` typing — use those if you don't need locale-code type-checking.

Server entry (`@plcharriere/svelte-i18n/server`): `createI18nHandle({ keyManifest?, resolveConfig? })`, `runWithConfig(config, fn, locale?)`. See [Multi-tenant servers](#multi-tenant-servers).

Vite entry (`@plcharriere/svelte-i18n/vite`): `svelteI18n()` — see [Per-route scoping](#per-route-scoping).

`createI18nReroute` accepts an optional `{ resolveConfig?: ({ url }) => config }` for the same multi-tenant case.

## Routing modes

Pick how the active locale is determined on each request. Set via `mode` on `createI18n()`.

### `path`

The locale is the first URL segment: `/en/about`, `/fr/about`. The default language can optionally be served unprefixed (`/about`).

- **Best for:** SEO-critical sites — each translation has a distinct, crawlable URL.
- **Switching:** `setLocale('fr')` client-navigates to the equivalent `/fr/...` URL, no full reload.
- **Internal links:** write `<a href="/about">` as-is. The library rewrites unprefixed internal `<a>` hrefs and `<form action>`s to carry the active locale — both in the SSR HTML (so crawlers, hover previews, copy-link, and middle-click see `/fr/about`) and in the DOM after a client-side switch. Default-locale pages stay unprefixed. Rewritten elements get a `data-i18n-href` / `data-i18n-action` attribute holding the original value.
  - Links that already name a locale (`<a href="/es/about">` in a language switcher) are left alone.
  - So are anchors with `download` or `rel="external"`: they point at static files or other apps, which no locale prefix serves.
  - Other tags (`<link>`, `<area>`…) are never touched.
- **Redirects:** `redirect(303, '/login')` from a load, action or endpoint on `/fr/account` lands on `/fr/login`. This covers page responses as well as the JSON redirects SvelteKit sends for client navigations and enhanced forms. Redirects to other origins, or to a path that already names a locale, are kept as-is.
- **Programmatic `goto('/x')`:** it's re-issued as `goto('/fr/x')`, but without your options (`replaceState`, `noScroll`, `keepFocus`, `state`). SvelteKit doesn't expose those to `beforeNavigate`, and other `beforeNavigate` callbacks see both navigations. Pass an already-localized URL when the options matter.
- **Locale roots** are `/fr`, not `/fr/`, matching SvelteKit's default `trailingSlash: 'never'`. On a site using `trailingSlash = 'always'`, SSR links to `/fr` get one 308 to `/fr/`. SEO links built for a request to `/fr/` keep the slash.
- **Back/forward** follows the history entry: going back from `/fr/cart` to `/cart` lands on the default-locale page.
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
- **Switching:** `setLocale('fr')` navigates to the configured domain for `fr`. Unmapped hosts fall back to the default (or 404, see `domainFallback`).
- **Variants:** a variant without its own `domains` inherits its parent's list. A host belongs to the locale that declares it (e.g. `en` over an `en-GB` that inherited it), whatever the declaration order. A variant with no domain of its own gets no hreflang alternate, and `setLocale()` to it warns and does nothing.

## Config options

```ts
createI18n({
  mode: 'path',                  // 'path' | 'cookie' | 'domain' (defaults to 'path')
  defaultLocale: 'en',
  defaultLocalePath: 'redirect', // 'redirect' | 'allow' | '404' — what to do with `/en/...` (path mode)
  locales: { ... },

  strict: false,             // throw instead of warn on missing keys / params / fallbacks
  cookieName: 'locale',      // cookie mode only
  domainFallback: 'default', // 'default' | '404' (domain mode)
  seo: true,                 // pass `false` to suppress getSeoLinks() output
  warnings: true,            // pass `false` to silence dev warnings (strict still throws)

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

**Keep the layout load navigation-aware:** each route's keys reach the browser through the root `+layout.server.ts` load, which SvelteKit only re-runs on client navigation if it reads something that changed. `getSeoLinks({ url })` reads `url` (even with `seo: false`), so the load above re-runs. A load that only returns `locals.i18n` must touch `url` itself (`url.pathname;`). Otherwise the browser keeps the first route's keys.

**What's scanned:** for each route, its `+page.svelte` and universal `+page.ts` / `+page.js`, every `+layout.svelte` (including `+layout@….svelte` resets), universal `+layout.ts` and `+error.svelte` above it, plus everything they import. That covers static and side-effect imports, `export … from` barrels, dynamic `import()`, `.js` specifiers that point at `.ts` files, root-relative `/src/…` imports, `$lib` and every `kit.alias` entry. Calls are `t('key')`, `t("key")`, ``t(`key`)`` (no `${}`), and calls through an import alias (`import { t as tr }`). Server-only files (`+page.server.ts`…) aren't scanned: they translate against the full dictionary on the server.

**Limitations:** member calls (`i18n.t('x')`) and renamed destructuring (`const { t: tr } = createI18n(…)`) aren't scanned; call the destructured `t`. Dynamic keys (`t(someVar)`) can't be discovered. Reference them as literals somewhere on the route — e.g. `t('errors.generic')` — to force them into the shipped set, or accept they'll resolve from the fallback chain instead.

**Dev HMR:** edit a locale file and translations swap in place. No reload, no state loss. Start using a new key in a component and the page refetches its data, so the key shows up without a reload.

## Multi-tenant servers

When one SvelteKit process serves multiple sites — each with its own `locales`, `defaultLocale`, and translations — build a config per tenant with `normalizeConfig()` and pass `resolveConfig` to scope it per request.

Keep the configs in a small registry module that both hooks can import. It must be browser-safe, because `hooks.ts` also runs in the browser. Fill it from the `init` server hook so it's ready before the first request:

```ts
// src/lib/tenants.ts — imported by both hooks; no server-only imports
import type { ResolvedI18nConfig } from '@plcharriere/svelte-i18n';

export const tenantConfigs = new Map<string, ResolvedI18nConfig>();
```

```ts
// src/hooks.server.ts
import { normalizeConfig } from '@plcharriere/svelte-i18n';
import { createI18nHandle } from '@plcharriere/svelte-i18n/server';
import { tenantConfigs } from '$lib/tenants';
import { loadTenants } from '$lib/server/tenants';

export const init = async () => {
  for (const tenant of await loadTenants()) {
    tenantConfigs.set(tenant.host, normalizeConfig(tenant.i18n));
  }
};

export const handle = createI18nHandle({
  resolveConfig: (event) => tenantConfigs.get(event.url.host) ?? FALLBACK_CONFIG
});
```

```ts
// src/hooks.ts — path mode only
import { createI18nReroute } from '@plcharriere/svelte-i18n';
import { tenantConfigs } from '$lib/tenants';

export const reroute = createI18nReroute({
  resolveConfig: ({ url }) => tenantConfigs.get(url.host)
});
```

- **Handle:** wraps each request in an AsyncLocalStorage scope, so concurrent requests can't see each other's config. The resolver may be async.
- **Reroute:** runs *before* the handle, so it needs its own lookup. It's only called on the server. In the browser the library uses the config the current page shipped. Returning `undefined` falls back to the `createI18n()` singleton. On SvelteKit ≥ 2.18 the resolver may also return a promise (async `reroute`), e.g. to load a tenant on first sight.
- **Browser:** tenant pages ship their config (minus the loaders) as `clientConfig` in `locals.i18n`, so client-side `t()`, `setLocale()` and `getLocales()` resolve against the tenant.
- **Caches:** the dictionary cache is keyed by the config object via `WeakMap`, so dropping a tenant from your registry makes its dictionaries GC-eligible. Compiled ICU formatters live in a shared bounded LRU cache (5,000 entries).

For non-handle SSR work (background jobs, scheduled renders), `runWithConfig` enters a scope manually. It doesn't load dictionaries, so load the locale's chain first:

```ts
import { loadChain, t } from '@plcharriere/svelte-i18n';
import { runWithConfig } from '@plcharriere/svelte-i18n/server';

await loadChain('fr', tenantConfig);
const subject = runWithConfig(tenantConfig, () => t('email.subject'), 'fr');
// t(), getSeoLinks(), getCurrentLocale() all see tenantConfig (and 'fr') in there.
// The locale argument defaults to the config's defaultLocale.
```

`createI18n()` writes the process-wide fallback config. A server that only serves tenants can skip it, as long as every resolver returns a tenant config. Use the untyped `t` export there, since the typed bundle comes from `createI18n()`.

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

See [`SPECS.md`](./SPECS.md) for the full specification — every requirement, every config option, every warning code.

## License

MIT
