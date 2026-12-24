# Svelte i18n Specs

Target: SvelteKit 3 and Svelte 5.57.1 or later.

## 1. Language Identifiers

The library identifies each supported language by a short string code.

Examples of supported language codes:

- `fr`
- `en`
- `pt`
- `es`

These built-in examples are base language identifiers.

Examples:

- `fr` means generic French, not specifically `fr-FR`
- `en` means generic English, not specifically `en-US` or `en-GB`
- `pt` means generic Portuguese, not specifically `pt-PT` or `pt-BR`
- `es` means generic Spanish, not specifically `es-ES` or `es-MX`

### Requirements

- The library must support a fixed set of language codes defined at initialization time.
- The supported language codes are application-defined.
- `fr`, `en`, `pt`, and `es` are example language codes used in this specification.
- Every active language must be identified by one of the configured supported codes.
- Language definitions must be declared in an object keyed by language code.
- A language definition may include optional metadata.
- The language definition must allow an `rtl` boolean flag for right-to-left languages such as Arabic or Hebrew.
- The language definition must allow `label` and `nativeLabel` fields.
- The language definition must allow a `parent` field for locale inheritance, such as `en-GB` extending `en`.
- The language definition must allow a `load` field — a dynamic import thunk such as `() => import('./locales/fr')` — that the library uses both to lazy-load the dictionary at runtime and to infer the schema type at compile time.
- Translation dictionaries must be keyed by these language codes.
- One supported language must be marked as the default language.
- The default language is `en`.
- The design must allow extended locale codes such as `en-GB` or `pt-BR`.

### Type Shape

```ts
type LocaleCode = string;
```

### Runtime Configuration Example

```ts
createI18n({
  mode: 'domain',
  defaultLocale: 'en',
  locales: {
    en: {
      label: 'English',
      nativeLabel: 'English',
      domains: ['example.com', 'en.example.com']
    },
    fr: {
      label: 'French',
      nativeLabel: 'Français',
      domains: ['example.fr']
    },
    ar: {
      label: 'Arabic',
      nativeLabel: 'العربية',
      rtl: true
    },
    'en-GB': {
      parent: 'en',
      label: 'English (UK)',
      nativeLabel: 'English (UK)',
      domains: ['example.uk']
    }
  }
});
```

### Language Definition Example

```ts
type LocaleDefinition = {
  label?: string;
  nativeLabel?: string;
  rtl?: boolean;
  parent?: string;
  domains?: string[];
  load?: () => Promise<{ default: Dictionary }>;
};
```

### Default Metadata Behavior

- `rtl` defaults to `false`
- `parent` is optional
- `label` and `nativeLabel` are optional
- `domains` is optional

### Metadata Inheritance

If a locale definition declares a `parent`, missing metadata fields must inherit from the parent locale definition.

Example:

```ts
locales: {
  ar: {
    label: 'Arabic',
    nativeLabel: 'Arabic',
    rtl: true
  },
  'ar-AE': {
    parent: 'ar',
    label: 'Arabic (AE)'
  }
}
```

In this example:

- `ar-AE.label` resolves to `'Arabic (AE)'`
- `ar-AE.nativeLabel` inherits from `ar`
- `ar-AE.rtl` inherits from `ar`

## 2. Default Language

The library must define a default language used as the primary language for initialization and fallback behavior.

The default language is `en`.

### Requirements

- The default language must be one of the supported language codes.
- The library must initialize with `en` as the default language unless explicitly configured otherwise.
- If no active language has been selected yet, the library must use the default language.
- The default language acts as the canonical fallback language when a translation cannot be resolved in the active language.
- The default language dictionary should be considered the reference dictionary for typing and key validation.
- The default language dictionary must define the canonical translation-key schema for typed `t()` keys.

### Runtime Configuration Example

```ts
createI18n({
  mode: 'path',
  locales: { fr: {}, en: {}, pt: {}, es: {} },
  defaultLocale: 'en'
});
```

## 3. Locale Routing Modes

The library must support configurable locale resolution modes.

### Requirements

- Locale resolution strategy must be configurable.
- The locale resolution mode must be configured through the top-level `mode` option passed to `createI18n()`.
- The library must support at least two routing modes:
- `path`: locale may be encoded in the URL path
- `cookie`: locale is resolved without requiring a locale segment in the URL path
- `domain`: locale is resolved from the request domain or subdomain
- The selected routing mode determines how the active locale is resolved for each request.

### Path Mode

In path mode, the application may select the active language from the first URL path segment.

Examples:

- `/fr/about`
- `/es/about`
- `/pt/contact`
- `/en/about`
- `/about`
- `/`

Requirements for path mode:

- An explicit locale in the first path segment must take precedence over all other locale sources.
- The default language may also be addressed through its explicit prefix, such as `/en/` and `/en/about`.
- The canonical public route for the default language may be the unprefixed route.
- Router integration should support browsing the default language through `/`-based routes without requiring the `/en` prefix.
- Unsupported language-like prefixes must produce a not found response. The library must not silently strip or remap an unknown prefix, because doing so would mask broken links and produce two URLs (`/xx/about` and `/about`) for the same content.
- For a non-default locale, root-relative `<a href>`, `<form action>` and `<button formaction>` / `<input formaction>` values without a locale must be localized in the server-rendered HTML, and in the DOM after a client-side switch and whenever links are rendered or updated after hydration, so that a click keeps its `data-sveltekit-*` options and hover, copy-link and preloading see the localized URL. Values that already name a locale, and anchors with `download` or `rel="external"`, must be left alone, as must anything written inside a `<script>`, a `<style>`, a `<textarea>` or a comment. An anchor that gains `download` or `rel="external"` after it was localized must get its original value back.
- The library must offer a `goto()` that localizes its URL and is otherwise SvelteKit's: same options, same promise. An unprefixed URL given to SvelteKit's own `goto()` must be re-issued in the active locale when SvelteKit announces it (not during another navigation). Link clicks must not be: links are already localized, so an unprefixed one is deliberate (a link to the default locale). The library must offer `localizeHref(href, locale?)` so callers can localize a URL themselves.
- Redirects to a root-relative or same-origin path without a locale must keep the active locale, whether returned or thrown by a load, action, endpoint or later handle. So must the relative ones that SvelteKit's `resolve()` gives on the server (`../login` on `/fr/account`).
- `localizeHref()` must accept what `resolve()` returns on the server, relative to the page being rendered.
- An `<a>` the library localized whose `href` the app then sets to another locale's URL must be left with that URL.
- A locale root must be built without a trailing slash (`/fr`), matching SvelteKit's default `trailingSlash`.
- Under SvelteKit's `paths.base`, the locale must be the first segment after the base (`/app/fr/about`), read from SvelteKit without extra configuration. Links, redirects, SEO links and `localizeHref()` must take and return paths that include the base, as SvelteKit's own `goto` and `redirect` do, and must leave paths outside the base unchanged.
- Server-rendered `./` and `../` values (what SvelteKit's `resolve()` produces while rendering with `paths.relative`) must be resolved against the page URL and localized when they leave the active locale.
- A remote function must run in the locale of the page that called it. A `command` or `form` request carries its page's URL. A `query` request doesn't: its locale must be read from the `Referer` header, falling back to the default locale.
- A redirect to the default locale's unprefixed URL must use a root-relative `Location`, so it stays correct behind a proxy.

### Cookie Mode

In cookie mode, the active locale is resolved without relying on a locale segment in the URL path.

Requirements for cookie mode:

- A `lang` query parameter must be supported as an explicit locale override in cookie mode.
- If a valid `lang` query parameter is present, it must take precedence over the locale cookie for that request.
- If a valid `lang` query parameter is present, the library must persist that locale choice into the locale cookie: on the server for a page load, and in the browser, once the navigation has started, for a link followed inside the app. A data request alone must not persist it, since SvelteKit makes the same one to preload a link that is only hovered.
- The requests a page's `load` makes with SvelteKit's `fetch` must be handled in the page's locale, whether or not the cookie holds it yet, and must not persist it in its place.
- While prerendering, where a page has no query string, the `lang` parameter must be treated as absent.
- The active locale must be resolved from a cookie when available.
- If no locale cookie is available, the library must use the default language, or, with `detectLocale: true`, the configured locale that suits the request's `Accept-Language` best: for each language by preference, that locale, a more general one, or a variant of the same language, in the script the visitor reads if there is one.
- A detected locale must not be persisted: the cookie holds the visitor's own choice, which must always win.
- Unprefixed routes such as `/` and `/about` may render different locales depending on the resolved cookie value. Pages must therefore be sent with `Vary: Cookie`, and `Accept-Language` when it is used.

### Domain Mode

In domain mode, the active locale is resolved from the request host.

Examples:

- `example.com` resolves to the default language
- `pt.example.com` resolves to `pt`
- `fr.example.com` resolves to `fr`

Requirements for domain mode:

- The library must allow mapping domains or subdomains to locales.
- A domain is a host, with its port when it isn't the default one. In `domain` mode, anything else (`https://example.fr`, `example.fr/`, `*.example.com`) must be rejected at initialization, and hosts must be compared as a request's URL has them: lowercase, in punycode, without a default port.
- An explicit domain-to-locale mapping must determine the active locale for the request.
- The base domain may resolve to the default language.
- Locale resolution in domain mode must happen before rendering localized content.
- If the request host does not match a configured locale mapping, the library must either fall back to the default language or reject the request, depending on configuration.
- If multiple locales list the same domain, the first one in declaration order must win, except that a variant never takes a domain from its parent: a variant's inherited `domains` belong to the parent, whatever the declaration order.
- `<code>.localhost`, on any port and whatever its case, must resolve to that locale unless a locale declares that host. From a `localhost` page, `setLocale()` and `localizeHref()` must stay on it: they must use the locale's own domain on `localhost` with the same port if it declares one, else `<code>.localhost` with that port.
- `setLocale()` to a locale with no domain of its own, and SEO alternates for it, must be skipped (with a `no-domain-mapping` warning for `setLocale()`).

Example metadata:

```ts
createI18n({
  mode: 'domain',
  defaultLocale: 'en',
  locales: {
    en: {
      label: 'English',
      nativeLabel: 'English',
      domains: ['example.com', 'en.example.com']
    },
    fr: {
      label: 'French',
      nativeLabel: 'Français',
      domains: ['example.fr']
    }
  }
});
```

### Open Design Note

Path mode, cookie mode, and domain mode should be treated as distinct configuration modes. Locale resolution behavior should not assume that another mode is active unless it is explicitly configured.

### Additional Configuration Options

`createI18n()` must accept the following optional top-level options beyond `mode`, `defaultLocale`, and `locales`:

- `strict?: boolean` — when `true`, validation events (missing keys, missing params, dotted schema keys, fallback-to-default, unknown locales) throw instead of emitting `console.warn`. Defaults to `false`.
- `cookieName?: string` — name of the locale cookie used in `cookie` mode. Defaults to `'locale'`.
- `cookieOptions?: { path?: string; domain?: string; sameSite?: 'lax' | 'strict' | 'none'; maxAge?: number }` — attributes of the locale cookie. Default to `'/'`, the page's own host, `'lax'` and one year. A value that would break the cookie must be rejected at initialization.
- `domainFallback?: 'default' | '404'` — behavior in `domain` mode when the request host matches no configured locale. `'default'` serves the default language; `'404'` returns a 404. Defaults to `'default'`.
- `seo?: boolean | { origin?: string; keepParams?: string[] }` — gate and options for the SEO helper defined in §12. When `false`, `getSeoLinks()` returns `undefined` so callers can wire `seo: getSeoLinks(...)` unconditionally without emitting tags. Defaults to `true`.
- `timeZone?: string` — IANA time zone for dates and times in messages. Defaults to each machine's own. An unknown zone must be rejected at initialization.
- `detectLocale?: boolean` — in `cookie` mode, use the browser's language until the visitor has a locale cookie. Defaults to `false`. No effect outside cookie mode, where the URL decides.
- `syncTabs?: boolean` — cross-tab locale sync via `BroadcastChannel` in `cookie` mode. Defaults to `true`. No effect outside cookie mode.
- `syncChannel?: string` — `BroadcastChannel` name used when `syncTabs` is enabled. Defaults to `'svelte-i18n'`.
- `defaultLocalePath?: 'redirect' | 'allow' | '404'` — path mode: what a request for the default locale's prefixed URL (`/en/about`) gets. `'redirect'` (301, or 308 for non-GET requests) to the unprefixed URL, `'allow'` serves both, `'404'` rejects it. Defaults to `'redirect'`.
- `warnings?: boolean` — emit diagnostics via `console.warn`. Defaults to `true`. `strict` still throws when `false`.

## 4. Locale Variants and Inheritance

The library must support extended locale codes that inherit from a base language.

Examples:

- `en-GB` extends `en`
- `en-US` extends `en`
- `pt-BR` extends `pt`
- `pt-PT` extends `pt`

### Requirements

- A locale variant must reference a base language.
- A `parent` naming a locale that isn't configured must be rejected at initialization, as an unknown `defaultLocale` is.
- A locale variant dictionary may be partial.
- A base language dictionary should be complete for all required translation keys.
- When a translation key is missing from a locale variant, the library must resolve the key from its base language.
- If the key is also missing from the base language, the library must continue fallback resolution using the default language.
- The fallback chain for a variant must preserve specificity before falling back to the default language.
- A locale without a `parent` may also be partial.
- If a locale without a `parent` is missing a translation key, the library must fall back to the default language.
- Falling back from a non-default locale to the default language because of a missing key must produce a warning.
- If the default language is also missing the key, the library must produce a warning for the unresolved key.

### Resolution Example

For active locale `en-GB`, translation lookup resolves in this order:

```ts
'en-GB' -> 'en' -> defaultLocale
```

If `defaultLocale` is `en`, the practical chain is:

```ts
'en-GB' -> 'en'
```

For active locale `pt-BR` with default language `en`, translation lookup resolves in this order:

```ts
'pt-BR' -> 'pt' -> 'en'
```

### Dictionary Model Example

```ts
const messages = {
  en: {
    common: {
      hello: 'Hello',
      colour: 'Color'
    }
  },
  'en-GB': {
    common: {
      colour: 'Colour'
    }
  }
};
```

In this example:

- If the active locale is `en-GB`, `t('common.hello')` resolves from `en`
- If the active locale is `en-GB`, `t('common.colour')` resolves from `en-GB`

### Design Implications

- Base language dictionaries act as shared defaults for their variants.
- Locale variants should only define overrides for strings that differ from the base language.
- The typing system should treat base-language keys as the required schema and allow locale-variant dictionaries to be partial.

## 5. Translation Lookup and Interpolation

The library must provide a translation function named `t`.

### Requirements

- The translation API must support key-based lookup through `t(key)`.
- The translation API must support named variable interpolation through `t(key, params)`.
- The `t` function must resolve translations from the current active locale managed by the library.
- The locale must not be passed as an argument to `t` during normal usage.
- Translation strings may contain ICU message syntax.
- Placeholder names must map to keys in the `params` object passed to `t`.
- The interpolation system must support at least string and number values.
- The same placeholder may appear multiple times in a single translation string.
- If a translation key cannot be resolved after fallback, `t()` must return an empty string.
- Missing translation keys must produce a backend warning.
- If a param is missing during message resolution, the library must report it and substitute a neutral value so the rest of the message still renders: `0` for number and plural arguments, the `other` branch for a select, and an empty string for plain variables. A date or time has no neutral value: a message missing one, or given `null`, must render empty rather than show a made-up date.
- Missing params must produce a backend warning.
- Only the params a call actually uses count: an argument inside a `select` or `plural` branch that isn't shown must not be reported as missing, nor blank the message.

### API Examples

```ts
t('my.string');
t('my.string', { count: 12 });
t('user.greeting', { name: 'Ada' });
t('cart.summary', { itemsCount: 3, discountCount: 1 });
t('profile.pronoun', { gender: 'female' });
```

### Message Example

```ts
{
  en: {
    my: {
      string: 'This is {count} number'
    },
    user: {
      greeting: 'Hello {name}'
    }
  }
}
```

### Resolution Examples

```ts
t('my.string', { count: 12 });
t('user.greeting', { name: 'Ada' });
```

These resolve to:

```ts
'This is 12 number'
'Hello Ada'
```

### ICU Example

```ts
{
  en: {
    cart: {
      title: 'My cart',
      available: '{count, plural, one {You have # discount available} other {You have # discounts available}}',
      summary:
        'You have {itemsCount, plural, one {# item} other {# items}} and {discountCount, plural, one {# discount} other {# discounts}}'
    }
  }
}
```

Example resolutions:

```ts
t('cart.title');
t('cart.available', { count: 1 });
t('cart.available', { count: 3 });
t('cart.summary', { itemsCount: 3, discountCount: 1 });
```

These resolve to:

```ts
'My cart'
'You have 1 discount available'
'You have 3 discounts available'
'You have 3 items and 1 discount'
```

### Select Example

```ts
{
  en: {
    profile: {
      pronoun:
        '{gender, select, male {He replied} female {She replied} other {They replied}}'
    }
  }
}
```

Example resolutions:

```ts
t('profile.pronoun', { gender: 'male' });
t('profile.pronoun', { gender: 'female' });
t('profile.pronoun', { gender: 'other' });
```

These resolve to:

```ts
'He replied'
'She replied'
'They replied'
```

### Runtime Model Note

The active locale is global application state managed by the library. In normal usage, route resolution and application initialization determine the active locale before `t` is called.

## 6. Server Rendering and Client-Side Locale Switching

The library must support server-side rendering for localized routes and client-side locale switching through SvelteKit navigation.

### Requirements

- Localized content must be rendered on the server whenever a route is server-rendered.
- The active locale for server rendering must be derived before rendering localized content.
- The client must hydrate using the same locale and translation data as the server-rendered response.
- Changing the locale on the client must not require a full page reload.
- Locale switching should preserve the current page and application state as much as possible, including the scroll position and focus.
- Changing the locale on the client must update the URL to the localized route through client-side navigation.
- Locale switching should behave like a standard Svelte route transition rather than a full document navigation.
- Changing the locale should navigate to the equivalent route in the target locale.
- The destination localized route must resolve translations through the normal SvelteKit route loading and server-rendering pipeline.
- The library should not require a separate client-side translation fetch mechanism for locale changes if route navigation already resolves the translated content.

### Expected Behavior

- A request to `/fr/about` should be rendered in French on the server.
- After hydration, if the user switches from `fr` to `en`, the application should navigate to `/en/about` or `/about`, depending on the default-language route policy.
- That navigation should behave like a normal Svelte client-side route change, without a full document reload.
- The destination page should be rendered through the standard localized route pipeline rather than patched in through a separate translation fetch step.

## 7. Locale Management Utilities

The library must expose utilities for reading and changing the active locale.

### Required API

- `setLocale(code)`
- `getCurrentLocale()`
- `getLocales()`

### Requirements

- `setLocale(code)` must set the active locale using one of the configured language codes.
- `setLocale(code)` must reject or ignore unknown locale codes.
- `setLocale(code)` must integrate with the configured routing mode when locale changes affect the URL, cookie, domain, or navigation flow.
- In `path` mode, `setLocale(code)` must navigate to the equivalent localized route.
- The cookie `setLocale(code)` writes must be the one the server writes: same name and attributes (`cookieOptions`), and `Secure` over https.
- In `cookie` mode, `setLocale(code)` must update the locale cookie and refresh route state through SvelteKit navigation or invalidation without a full page reload. A page that is loading meanwhile must end up in the new locale too.
- On the 404 page of a URL no route matches, which SvelteKit can neither navigate to nor refresh, `setLocale(code)` must load the page in the new locale from the server, as must a tab that follows another one's switch.
- In `domain` mode, `setLocale(code)` must navigate to the mapped locale domain.
- In `domain` mode, if the target locale has no configured domain, `setLocale(code)` must do nothing.
- In `domain` mode, `setLocale(code)` must do nothing when the current host already belongs to that locale.
- `getCurrentLocale()` must return the current locale definition for the active locale.
- `getLocales()` must return all configured locales together with their definitions.
- `localizeHref(href, locale?)` must return the URL of a root-relative app path in the given locale (default: the active one): prefixed in `path` mode (replacing any locale prefix), with `?lang=` in `cookie` mode and on the locale's own domain in `domain` mode when the locale isn't the active one. In `path` mode, the default locale's URL must name it (`/en/about`) when another locale is active, unless `defaultLocalePath` is `'404'`, so it isn't localized back. In `cookie` mode, a `?lang=` naming another locale must be dropped for the active one. Other hrefs must be returned unchanged.
- `withLocale(code, run)`, from the server entry, must run `run` with `code` as the active locale and its texts loaded, across asynchronous work, inside a request or out of one, and leave the rest of the request as it was. An unknown code must give the default locale, with an `unknown-locale` warning.
- `setTestLocale(code)`, from the testing entry, must load the locale's texts and make it the active one for the whole process, whatever the page or request says, re-rendering mounted components. Without a code, it must undo that. An unknown code must reject.
- `translator(data)` must return a `t()` bound to a page's i18n data (its locale and delivered dictionaries), for universal loads, which run in the browser before `<I18n />` adopts the new page's data.

### API Shape Example

```ts
setLocale('fr');

const currentLocale = getCurrentLocale();
const locales = getLocales();
```

### Return Value Example

```ts
getCurrentLocale();
// {
//   code: 'en',
//   label: 'English',
//   nativeLabel: 'English',
//   rtl: false
// }
```

```ts
getLocales();
// [
//   {
//     code: 'en',
//     label: 'English',
//     nativeLabel: 'English',
//     rtl: false
//   },
//   {
//     code: 'fr',
//     label: 'French',
//     nativeLabel: 'Français',
//     rtl: false
//   }
// ]
```

## 8. Translation File Format

The library must support one TypeScript translation file per locale.

Examples:

- `locales/en.ts`
- `locales/en-US.ts`
- `locales/fr.ts`

### Requirements

- Translation files must be keyed by locale code.
- Translation files must use TypeScript format.
- The library must support nested object dictionaries.
- Translation paths must be defined through object nesting only.
- Translation files must support a `schema()` helper for typed locale definitions.
- Translation files must support plain string leaves for messages without explicit param typing.
- Translation files must support a `typed()` helper for messages with explicit param typing.
- Locale files should be loaded lazily per locale when needed.
- Locale files should be loaded primarily through the server-side rendering and SvelteKit route-loading pipeline.
- If fallback resolution requires the default locale and it is not yet loaded for the current request, the library must load the default locale at that time.
- Loaded locale files may be cached after first load.

### Nested-Object Example

```ts
export default schema({
  home: {
    title: 'Welcome',
    subtitle: 'Start here'
  },
  cart: {
    items: typed<{ count: number }>(
      '{count, plural, one {# item} other {# items}}'
    )
  }
});
```

### Nested Plural Example

```ts
export default schema({
  cart: {
    title: 'My cart',
    description: {
      discount: 'Click here to get discounts',
      available: typed<{ count: number }>(
        '{count, plural, one {# discount available} other {# discounts available}}'
      )
    },
    items: typed<{ count: number }>(
      '{count, plural, zero {# articles} one {# article} other {# articles}}'
    )
  }
});
```

### Resolution Requirement

Nested object paths must resolve directly through `t()`:

```ts
t('home.title');
```

This must resolve to:

```ts
'Welcome'
```

The nested object model must also support ICU message strings at leaf paths such as:

- `t('cart.title')`
- `t('cart.description.discount')`
- `t('cart.description.available', { count: 0 })`
- `t('cart.items', { count: 2 })`

Example resolutions:

```ts
t('cart.title');
t('cart.description.discount');
t('cart.description.available', { count: 1 });
t('cart.description.available', { count: 3 });
t('cart.items', { count: 0 });
t('cart.items', { count: 2 });
```

These resolve to:

```ts
'My cart'
'Click here to get discounts'
'1 discount available'
'3 discounts available'
'0 articles'
'2 articles'
```

### Invalid Dotted Property Names

Dotted property names must not be used as schema keys.

Example invalid schema:

```ts
export default schema({
  cart: {
    items: typed<{ count: number }>(
      '{count, plural, one {# item} other {# items}}'
    )
  },
  'cart.items': typed<{ count: number }>(
    '{count, plural, one {# article} other {# articles}}'
  )
});
```

### Dotted-Key Handling

- Dotted property names such as `'cart.items'` must be treated as invalid schema definitions.
- Validation must fail or warn clearly when dotted property names are used in a schema object.
- Translation paths must be expressed through nested object structure only.

## 9. ICU Message Format

The library must support ICU message syntax for interpolation and pluralization.

### Requirements

- Translation message leaves must be strings.
- ICU variable interpolation such as `{name}` must be supported.
- ICU plural syntax such as `{count, plural, one {...} other {...}}` must be supported.
- ICU select syntax such as `{gender, select, male {...} female {...} other {...}}` must be supported.
- The plural category keywords `zero`, `one`, `two`, `few`, `many`, and `other` must be supported.
- The library must use the active locale to select plural categories through locale-aware plural rules.
- The `other` plural category must be supported as the fallback form.
- Multiple plural or interpolation expressions may appear in a single message string.
- ICU expressions must be usable in nested-object dictionaries.
- Plain ICU strings without `typed()` remain valid but do not contribute TypeScript param typing.
- Plain ICU strings without `typed()` must not be treated as typed message definitions during validation.

### Rich Text

- `<T key params>` must render a message whose text holds `<tags>`. Each tag must be rendered by the snippet of the same name given to `<T>`, which receives the tag's content as a snippet. Tags may be nested, be inside a plural or select branch, and be empty (`<icon/>`).
- `<b>`, `<i>`, `<strong>`, `<em>` and `<br>` must render without a snippet, and a snippet of that name must replace them.
- A message or a param must never bring other HTML: a tag without a snippet shows its content with a `missing-tag` warning, a tag with attributes is a malformed message, and params are rendered as text.
- A malformed message must be shown as plain text, as `t()` shows it, or as written when `t()` can't read it either, and reported.
- A param and a tag of the same name must be independent.
- An apostrophe between a letter and a tag (`l'<b>été</b>`) must be read as an apostrophe.
- `t()` must return tags as they are written.
- `<T>` must agree with `t()` on everything else: the key's lookup, warnings, reactivity, server rendering and hydration. When a param changes, the elements around it must be kept.

### English Example

```ts
export default schema({
  cart: {
    items: typed<{ count: number }>(
      '{count, plural, one {# item} other {# items}}'
    ),
    available: typed<{ count: number }>(
      '{count, plural, one {You have # discount available} other {You have # discounts available}}'
    )
  }
});
```

Examples:

- `t('cart.items', { count: 1 })` resolves to `1 item`
- `t('cart.items', { count: 2 })` resolves to `2 items`
- `t('cart.items', { count: 0 })` resolves to `0 items`
- `t('cart.available', { count: 1 })` resolves to `You have 1 discount available`
- `t('cart.available', { count: 4 })` resolves to `You have 4 discounts available`

### French Example

```ts
export default schema({
  cart: {
    items: typed<{ count: number }>(
      '{count, plural, zero {# article} one {# article} other {# articles}}'
    ),
    available: typed<{ count: number }>(
      '{count, plural, zero {Vous avez # réduction disponible} one {Vous avez # réduction disponible} other {Vous avez # réductions disponibles}}'
    )
  }
});
```

Examples:

- `t('cart.items', { count: 0 })` resolves to `0 article`
- `t('cart.items', { count: 1 })` resolves to `1 article`
- `t('cart.items', { count: 2 })` resolves to `2 articles`
- `t('cart.available', { count: 0 })` resolves to `Vous avez 0 réduction disponible`
- `t('cart.available', { count: 3 })` resolves to `Vous avez 3 réductions disponibles`

### Multiple Plurals In One Message

```ts
export default schema({
  cart: {
    summary: typed<{ itemsCount: number; discountCount: number }>(
      'You have {itemsCount, plural, one {# item} other {# items}} and {discountCount, plural, one {# discount} other {# discounts}}'
    ),
    summaryWithName: typed<{
      name: string;
      itemsCount: number;
      discountCount: number;
    }>(
      '{name} has {itemsCount, plural, one {# item} other {# items}} and {discountCount, plural, one {# discount} other {# discounts}}'
    )
  }
});
```

Example:

- `t('cart.summary', { itemsCount: 3, discountCount: 1 })` resolves to `You have 3 items and 1 discount`
- `t('cart.summaryWithName', { name: 'Ada', itemsCount: 1, discountCount: 2 })` resolves to `Ada has 1 item and 2 discounts`

### Select Example

```ts
export default schema({
  profile: {
    pronoun: typed<{ gender: 'male' | 'female' | 'other' }>(
      '{gender, select, male {He replied} female {She replied} other {They replied}}'
    )
  }
});
```

Examples:

- `t('profile.pronoun', { gender: 'male' })` resolves to `He replied`
- `t('profile.pronoun', { gender: 'female' })` resolves to `She replied`
- `t('profile.pronoun', { gender: 'other' })` resolves to `They replied`

## 10. Typed Schema API

The library must support typed translation authoring through `schema()` and `typed()`.

### Requirements

- `schema()` must define the canonical translation schema for a locale file.
- `typed()` must allow explicit TypeScript typing of message params.
- Plain string leaves must remain valid inside `schema()` for messages without explicit param typing.
- The canonical locale schema must provide typed translation keys for `t()`.
- `createI18n()` must return a `T` component typed the same way: `<T key params>` must reject unknown keys, missing or mistyped params, and tags that aren't snippets.
- When a message is defined through `typed()`, `t()` should enforce the declared param shape for that key.
- Typed message params should be derived from the combined param usage across all locales for the same translation key.
- If multiple locales define different params for the same translation key, the resulting `t()` param type must include all of those params.
- This combined param type may therefore require params that are only used by some locales.
- When the key is a union (`t(ok ? 'a' : 'b')`), params must be required if any of the keys is typed, with the params of all of them. When it is every key of the schema (`t(key)` with `key: TypedKey<…>`), no params can suit all messages: they must be optional.
- An unfinished or misspelt key must not make type checking slow, whatever the number of locales and typed messages.

### Schema Registration

- `createI18n()` must derive `t()`'s key and param typing automatically from the `locales` map passed to it.
- Each locale definition's `load` function must be a dynamic `import()` expression with a literal path so TypeScript can resolve the locale module's default-export type at the call site.
- The library must infer the merged schema from every `load` in the map by intersecting each loaded module's `default` export. No generic argument, tuple, barrel, or `declare global` block may be required of the user.
- Typed keys and their combined param shapes must be derived from this inferred schema at compile time; no generated `.d.ts` file is required.
- Adding a new locale must require exactly one additional entry in the `locales` map — metadata and loader together — and no edits elsewhere.
- Runtime locale loading must use the same `load` functions; the library must not require a second parallel loader map.

### Registration Example

`createI18n()` returns the typed locale bundle — `t` plus the locale
helpers (`setLocale`, `getCurrentLocale`, `getDefaultLocale`, `getLocales`,
`isLoadingLocale`, `getLoadingLocale`) — all typed against the configured
`locales` map. Each helper is also re-exported standalone from
`@plcharriere/svelte-i18n` with loose `string` typing for callers that
don't need strict locale-code checking. `getSeoLinks` is locale-agnostic
and lives only on the package.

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
    en:      { label: 'English',                          load: () => import('./locales/en') },
    'en-GB': { parent: 'en', label: 'English (UK)',       load: () => import('./locales/en-GB') },
    fr:      { label: 'French',  nativeLabel: 'Français', load: () => import('./locales/fr') },
    ar:      { label: 'Arabic',  rtl: true,               load: () => import('./locales/ar') }
  }
});
```

```ts
// Any component
import { setLocale, getCurrentLocale, getLocales, getSeoLinks } from '@plcharriere/svelte-i18n';
import { t } from '../i18n';
```

### Combined-Params Example

```ts
// locales/en.ts
export default schema({
  cart: {
    items: typed<{ count: number }>('{count, plural, one {# item} other {# items}}')
  }
});

// locales/fr.ts
export default schema({
  cart: {
    items: typed<{ style: 'short' | 'long' }>(
      '{count, plural, one {# article} other {# articles}}'
    )
  }
});
```

With both locales registered through the `locales` map's `load` fields, `t('cart.items', ...)` must require both params together:

```ts
t('cart.items', { count: 2, style: 'short' }); // ✅

// @ts-expect-error — missing `style` (declared by fr)
t('cart.items', { count: 2 });

// @ts-expect-error — missing `count` (declared by en)
t('cart.items', { style: 'long' });
```

## 11. Validation And Document Integration

The library must support validation and document-level locale integration.

### Requirements

- The library must support runtime validation for missing translations, keys, and params.
- The library must support development-time validation for missing translations, keys, and params.
- The library must apply locale direction to the document, including the `dir` attribute.
- The library must apply the active locale code to the `lang` attribute of the root `<html>` element.
- The library must apply the resolved text direction to the `dir` attribute of the root `<html>` element.
- The library should support head-tag integration for locale-aware metadata such as canonical links and alternate links.
- Locale metadata may include a `domains` field for use in domain-based locale routing.

### Build-Time Check

- With the Vite plugin, a production build must compare every locale with the default one (completed by its parents), and report: texts a root locale lacks, texts the default locale lacks, messages ICU can't read, a placeholder disabled by an apostrophe, and params and tags the default message doesn't have or that a translation leaves out.
- Missing texts of a variant must not be reported: it shows its parent's. A param declared by any locale's `typed<{ … }>()` for that key must be accepted in all. Where the declared names can't be told (`typed<Params>()`), params must not be reported as unknown.
- `check: 'error'` must make the build fail on them, except on a translation that only leaves out a param or a tag. `check: false` must turn the check off. The default must only report.
- A config that can't run on its own must give a warning (a failure with `'error'`), and a locale that can't be loaded must not prevent checking the others.
- The plugin must also warn, with file and line, of the `t()` calls that run only when their file loads or their component is created, in every app file the build or the dev server handles, server files included: once for all at the end of a build, and as files are read in development. Calls in functions, getters, classes and `$derived`, and a `$state`'s own first value, must not count, nor must one the plugin isn't sure of. They must never fail a build, and `check: false` must turn this off.

### Warning Codes

Diagnostics are prefixed `[svelte-i18n] <code>:`. Per-render ones are reported once per key, capped at 1,000 distinct keys per code per process, after which a single notice says further warnings are suppressed. In strict mode every occurrence throws. `quoted-placeholder`, `unlocalized-goto`, `client-locales` and `seo-origin` are advice: they are given once per process (once per message for `quoted-placeholder`) and never throw.

| Code | When |
| --- | --- |
| `missing-key` | `t()` found the key in no locale of the fallback chain. |
| `fallback-to-default` | The key came from the default locale as a cross-language fallback (not from a parent). |
| `missing-param` | An ICU message is missing a parameter; a neutral value is substituted. |
| `icu-error` | ICU formatting failed; `t()` returns `''`, and `<T>` shows the message as plain text. |
| `missing-tag` | `<T>` has no snippet for a tag of its message; the tag's content is shown alone. |
| `missing-loader` | A root locale (no `parent`) has no `load`. A variant without one is treated as empty, silently. |
| `unknown-locale` | `setLocale()` or `withLocale()` was called with an unconfigured code. |
| `no-domain-mapping` | Domain mode: `setLocale()` to a locale with no domain of its own. |
| `dotted-schema-key` | A locale file uses a dotted property name instead of nested objects. |
| `quoted-placeholder` | A message has an apostrophe right before a placeholder (`d'{count}`), which ICU reads as a quote. Development only. |
| `unlocalized-goto` | SvelteKit's own `goto('/x')` had to be issued again in the active locale. Development only. |
| `client-locales` | A locale was loaded in the browser, which the production build won't allow. Development only. |
| `seo-origin` | Pages are prerendered without SvelteKit's `paths.origin`. |
| `invalid-locale-code` | A configured code isn't a BCP 47 tag; formatting uses the corrected tag (`zh_TW` → `zh-TW`) or the runtime default. |

## 12. SEO Link Integration

The library must support locale-aware SEO link generation for use in `<svelte:head>`.

### Requirements

- The library must expose a helper for generating SEO link data for the current route.
- The SEO helper must provide a canonical URL for the active locale page.
- The SEO helper must provide alternate locale URLs when the current routing mode supports locale-specific URLs.
- The SEO helper may provide an `x-default` URL for the default locale entrypoint.
- The SEO helper should return structured data that the application can render into `<link>` tags inside `<svelte:head>`.
- In `cookie` mode, the SEO helper must generate alternate locale links using the `?lang=` query parameter.
- SEO URLs must not carry the page's own fragment, nor its query string except the parameters listed in `seo.keepParams`.
- SEO URLs must use `seo.origin` when it is set (only its protocol in `domain` mode), and the request's origin otherwise. Prerendering on SvelteKit's placeholder origin must produce a warning, with or without `seo.origin`: its crawler only follows hreflang links to the origin it renders on.
- In `domain` mode, URLs must use each domain's own port, not the request's.
- `hreflang` and `<html lang>` must be valid language tags: `zh-TW` for a locale configured as `zh_TW`.

### Example API Shape

```ts
const seo = getSeoLinks();
```

### Example Return Value

```ts
{
  canonical: 'https://example.fr/about',
  alternates: [
    { hreflang: 'en', href: 'https://example.com/about' },
    { hreflang: 'fr', href: 'https://example.fr/about' },
    { hreflang: 'en-GB', href: 'https://example.uk/about' }
  ],
  xDefault: 'https://example.com/about'
}
```

### Cookie Mode Example

```ts
{
  canonical: 'https://example.com/about?lang=fr',
  alternates: [
    { hreflang: 'en', href: 'https://example.com/about' },
    { hreflang: 'fr', href: 'https://example.com/about?lang=fr' },
    { hreflang: 'en-GB', href: 'https://example.com/about?lang=en-GB' }
  ],
  xDefault: 'https://example.com/about'
}
```

### Default-Locale Canonical Form

The default locale must use its unparameterized canonical form in every SEO
URL — canonical, alternates, and `xDefault`. A single page must not be
advertised to crawlers under two distinct URLs.

- In `path` mode, the default-locale URL is unprefixed: `/about`, not
  `/en/about`.
- In `cookie` mode, the default-locale URL has no `?lang=` parameter:
  `/about`, not `/about?lang=en`.
- In `domain` mode, the default-locale URL uses the default language's first
  configured domain.

### Example Svelte Usage

```svelte
<svelte:head>
  <link rel="canonical" href={seo.canonical} />
  {#each seo.alternates as alt}
    <link rel="alternate" hreflang={alt.hreflang} href={alt.href} />
  {/each}
  {#if seo.xDefault}
    <link rel="alternate" hreflang="x-default" href={seo.xDefault} />
  {/if}
</svelte:head>
```

### Typed Schema Example

```ts
export default schema({
  cart: {
    title: 'My cart',
    empty: 'Your cart is empty',
    items: typed<{ count: number }>(
      '{count, plural, one {# item} other {# items}}'
    ),
    summary: typed<{ itemsCount: number; discountCount: number }>(
      'You have {itemsCount, plural, one {# item} other {# items}} and {discountCount, plural, one {# discount} other {# discounts}}'
    )
  }
});
```

### Typed Usage Example

```ts
t('cart.title');
t('cart.items', { count: 3 });
t('cart.summary', { itemsCount: 3, discountCount: 1 });
```

## 13. Per-Route Dictionary Scoping

The library may ship, on each request, only the translation keys statically referenced by the active route. Consumers opt in by installing the bundled Vite plugin. Without the plugin, every request ships the full dictionary for the active locale plus its fallback chain — behavior is unchanged.

### Requirements

- The library must expose a Vite plugin via the `./vite` subpath export.
- The plugin must statically scan each SvelteKit route — `+page.svelte`, its layouts and error boundaries, their universal loads, and their transitive imports — for `t()` calls at build/dev time, including member calls (`i18n.t('...')`), calls through a `translator()`, and names `t` or `translator` are given by import aliases, renamed re-exports or renamed destructuring in any scanned file. Dynamic `import()` must be followed in scripts and markup; `import.meta.glob` must count as a dynamic key. The `key` of a `<T>` must be read as the first argument of a `t()` call, under the names `T` is given, and a `T` of another package must not count. Remote function modules (`*.remote.ts`) run on the server and must not be scanned, and neither must the locale files. A comment inside an import list must not hide the import or the names it binds.
- The plugin must produce a per-route manifest keyed by `event.route.id`, mapping each route to the set of dotted keys referenced from that route's component tree.
- Installing the plugin must not require additional wiring in `hooks.server.ts`. The consumer's `createI18nHandle()` call with no arguments must automatically pick up the manifest.
- Consumers must be able to override or supply their own manifest by passing `keyManifest` to `createI18nHandle()`.
- Scoping must apply in development as in production, also when the library is installed from npm and an adapter pre-bundles server dependencies.
- When a manifest is available, the server handle must prune `event.locals.i18n` to only the keys the active route statically references.
- The manifest must list the keys of each layout (with its error page and universal load) once, by the id of its folder, and for each route those that no layout above it has.
- The texts of a layout must reach the browser once per locale and page load: they come as parts apart from the page's own (`shared`), each with an id made from its content. The browser must keep them, and name the ones it has in an `x-svelte-i18n-held` header on SvelteKit's data requests. `getI18nPageData(event)` must leave those out, and send everything to a browser that names none, when a page itself is requested, and while prerendering. A route that needs every key must get them as one such part.
- `getI18nPageData(event)` must make SvelteKit run its load again whenever its result would differ, and otherwise not: outside path mode, a change of a query parameter that neither the locale nor the SEO links depend on must not cause a request.
- A browser that receives data without a part it doesn't have (a cached answer to another one) must reload the page, without reporting missing keys. Data responses that a load made cacheable must vary on that header, and on what picks the locale in cookie mode.
- Pruning must be fallback-aware: each locale in the fallback chain must ship only the keys its descendant locale is missing. When the active locale is complete for a route, its ancestor locales must ship as empty subsets.
- URLs no route matches (404) must ship the keys of the root layout and root error page, listed in the manifest under the root folder. A manifest of the consumer's can add keys as `notFound`.
- Routes not present in the manifest must ship every key. The library must never refuse to render a route because its keys were not enumerated at build time.
- Whatever is shipped, each key must ship once, from the first locale of the chain that has a text for it, and `t()` must find in it exactly what it would find in the full dictionaries.
- With the plugin, the manifest and the locale files imported by the file that calls `createI18n()` must not be part of the browser build, unless `clientLocales: true` asks for the locale files. Other imports of files in the locale directory must be left alone. Without the locale files, `loadDictionary()` and `loadChain()` must reject in the browser with an error naming that option, and give a notice in development. A browser build that left no locale file out must produce a warning.
- With `localeAssets: true`, the server build must not hold the texts of those same locale files either: each must become a JSON static asset that the server reads through SvelteKit's `read()` when the locale is first needed, then keeps. Pages must be identical with and without the option, prerendered ones included. A request must never wait for a read started by another request, since some platforms drop the I/O of a request that ends. Locale files must see the app's `import.meta.env` and `define` values; one that can't run during the build must fail it, with an error naming the file. A server build that found no locale file must produce a warning. The option must not change development.
- A literal first argument ships that key, with or without a TypeScript assertion (`t('cart.title' as Key)`). A ternary ships the keys of both sides. A template literal or concatenation with a static head (`` t(`errors.${code}`) ``, `t('errors.' + code)`) ships every key under that prefix, recorded in the manifest as `errors.*`.
- A manifest key naming a subtree (`cart`) ships every leaf under it, each from the first locale of the chain that has it.
- A key the scanner can't read (`t(someVar)`, or any first argument that isn't a plain string), a `t` passed on instead of called (`keys.map(t)`, `menu(t)`, `{t}` as a prop) and an `import()` whose module isn't a plain string must never be pruned away silently: routes that render such a call must ship full dictionaries (manifest entry `*`), and the plugin must warn once per call with its file and line. Calls in comments, function declarations, calls to a `t` the file doesn't import or destructure, and an apostrophe-`t` in text (`don't (ever)`) must not count.

### Consumer Setup Example

```ts
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteI18n } from '@plcharriere/svelte-i18n/vite';

export default {
  plugins: [svelteI18n(), sveltekit()]
};
```

```ts
// src/hooks.server.ts
import './i18n';
import { createI18nHandle } from '@plcharriere/svelte-i18n/server';

export const handle = createI18nHandle();
```

### Fallback Chain Examples

**Two-hop chain** (active `fr`, chain `fr → en`) on route `/cart`:

- `fr` has every `cart.*`, `nav.*`, and `common.*` key the route needs:
  - `fr` must ship the full route subset: `{ cart: {...}, nav: {...}, common: {...} }`.
  - `en` must ship `{}` — `fr` already provided everything.
- If `fr` is missing one key (say `cart.empty`):
  - `fr` ships every other key.
  - `en` ships only `{ cart: { empty } }`.

**Three-hop chain** (active `pt-BR`, chain `pt-BR → pt → en`) on route `/cart`:

- `pt-BR` has `cart.title` and `cart.items` only; `pt` has the rest of `cart.*` plus `nav.*` and `common.*`; `en` is the canonical reference:
  - `pt-BR` must ship `{ cart: { title, items } }` — its overrides.
  - `pt` must ship every remaining key the route needs: `{ cart: { empty, summary, ... }, nav: {...}, common: {...} }`.
  - `en` must ship `{}` — everything has been claimed by the time its turn arrives.
- If `pt-BR` and `pt` combined leave a gap, only those leftover keys ship from `en`.

## 14. Developer-Mode Hot Swap

The Vite plugin, when installed, must provide a developer-mode hot-swap path for locale file edits.

### Requirements

- When a file under the locale source directory changes, the server must load the new file on its next request: the plugin must leave Vite's server-side update in place.
- The plugin must tell the browser through a Vite HMR custom event, and suppress the browser's default full reload for locale files.
- The browser must then refetch its page data, which carries the new dictionaries, and re-run every reactive `t()` call and every load (including those using `translator()`) without a full page reload.
- In `cookie` mode, following a link whose `?lang=` names another locale must bring every load's texts in that locale, also when SvelteKit has no other reason to run the load again.
- Browser state — scroll position, JavaScript state, form inputs — must be preserved across the swap.
- When a route's key set changes (a component starts using a key), the server must use the new manifest on its next request and the browser must refetch its page data the same way.
