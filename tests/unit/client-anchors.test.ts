import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({
	beforeNavigate: vi.fn(),
	goto: vi.fn(async () => {}),
	refreshAll: vi.fn(async () => {})
}));

import {
	localizedNavigationTarget,
	rewriteAnchor
} from '../../src/lib/client-links.ts';
import { normalizeConfig } from '../../src/lib/config.ts';

const config = normalizeConfig({
	mode: 'path',
	defaultLocale: 'en',
	locales: { en: {}, fr: {}, es: {} }
});

function anchor(attrs: Record<string, string>) {
	const map = new Map(Object.entries(attrs));
	return {
		getAttribute: (n: string) => map.get(n) ?? null,
		setAttribute: (n: string, v: string) => void map.set(n, v),
		removeAttribute: (n: string) => void map.delete(n),
		attrs: map
	};
}

describe('rewriteAnchor', () => {
	it('localizes an unprefixed link and marks it', () => {
		const a = anchor({ href: '/cart' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr/cart');
		expect(a.attrs.get('data-i18n-href')).toBe('/cart');
	});

	it('re-localizes its own links after a locale switch (SSR- or client-localized)', () => {
		const a = anchor({ href: '/fr/cart?x=1', 'data-i18n-href': '/cart?x=1' });
		rewriteAnchor(a, 'fr', config); // <I18n /> mounts on the page the server rendered
		expect(a.attrs.get('href')).toBe('/fr/cart?x=1');
		rewriteAnchor(a, 'es', config);
		expect(a.attrs.get('href')).toBe('/es/cart?x=1');
		rewriteAnchor(a, 'en', config);
		expect(a.attrs.get('href')).toBe('/cart?x=1');
		expect(a.attrs.has('data-i18n-href')).toBe(false);
	});

	it('leaves explicit locale links alone (language switchers)', () => {
		const a = anchor({ href: '/fr/about' });
		rewriteAnchor(a, 'es', config);
		expect(a.attrs.get('href')).toBe('/fr/about');
		rewriteAnchor(a, 'en', config);
		expect(a.attrs.get('href')).toBe('/fr/about');
		expect(a.attrs.has('data-i18n-href')).toBe(false);
	});

	it('re-localizes a link that hydration reset to its original href', () => {
		// Svelte resets dynamic hrefs (`href={x}`) to the client value during hydration.
		const a = anchor({ href: '/cart', 'data-i18n-href': '/cart' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr/cart');
	});

	it('follows a dynamic href that changed since it was localized', () => {
		const a = anchor({ href: '/other', 'data-i18n-href': '/cart' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr/other');
		expect(a.attrs.get('data-i18n-href')).toBe('/other');
	});

	it('localizes the home link as /fr', () => {
		const a = anchor({ href: '/' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr');
	});

	it('skips download and rel="external" anchors', () => {
		const cases: Record<string, string>[] = [
			{ href: '/brochure.pdf', download: '' },
			{ href: '/admin', rel: 'noopener external' }
		];
		for (const attrs of cases) {
			const a = anchor(attrs);
			rewriteAnchor(a, 'fr', config);
			expect(a.attrs.get('href')).toBe(attrs.href);
		}
	});

	it('matches the server on rel tokens: only a whole `external` token skips', () => {
		const kept = anchor({ href: '/kept', rel: 'no-external external-link' });
		rewriteAnchor(kept, 'fr', config);
		expect(kept.attrs.get('href')).toBe('/fr/kept');
		const skipped = anchor({ href: '/admin', rel: 'nofollow EXTERNAL' });
		rewriteAnchor(skipped, 'fr', config);
		expect(skipped.attrs.get('href')).toBe('/admin');
	});

	it('ignores external and protocol-relative links', () => {
		for (const href of ['https://x.com/a', '//cdn.x.com/a', 'mailto:a@b.c', '#top']) {
			const a = anchor({ href });
			rewriteAnchor(a, 'fr', config);
			expect(a.attrs.get('href')).toBe(href);
		}
	});

	it("keeps an explicit link to another locale set on an anchor it localized before", () => {
		const a = anchor({ href: '/cart' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr/cart');
		// The app turns it into a language-switcher link for the same page.
		a.setAttribute('href', '/es/cart');
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/es/cart');
		expect(a.attrs.has('data-i18n-href')).toBe(false);
	});

	it('keeps an explicit link hydration sets over server HTML that had it wrong', () => {
		const a = anchor({ href: '/es/about', 'data-i18n-href': '/about' }); // rendered on /fr
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/es/about');
		expect(a.attrs.has('data-i18n-href')).toBe(false);
	});

	it('drops stale data-i18n-href when href becomes external or is removed', () => {
		const a = anchor({ href: '/about' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('data-i18n-href')).toBe('/about');

		a.setAttribute('href', 'https://example.com');
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.has('data-i18n-href')).toBe(false);

		// A later explicit locale link must not inherit the old marker.
		a.setAttribute('href', '/fr/about');
		rewriteAnchor(a, 'en', config);
		expect(a.attrs.get('href')).toBe('/fr/about');

		// Removing href also clears the marker.
		const b = anchor({ href: '/cart' });
		rewriteAnchor(b, 'fr', config);
		b.removeAttribute('href');
		rewriteAnchor(b, 'fr', config);
		expect(b.attrs.has('data-i18n-href')).toBe(false);
	});

	it('restores a localized anchor when download or rel="external" is added later', () => {
		const a = anchor({ href: '/brochure.pdf' });
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/fr/brochure.pdf');

		a.setAttribute('download', '');
		rewriteAnchor(a, 'fr', config);
		expect(a.attrs.get('href')).toBe('/brochure.pdf');
		expect(a.attrs.has('data-i18n-href')).toBe(false);

		const b = anchor({ href: '/admin' });
		rewriteAnchor(b, 'fr', config);
		b.setAttribute('rel', 'noopener external');
		rewriteAnchor(b, 'fr', config);
		expect(b.attrs.get('href')).toBe('/admin');
		expect(b.attrs.has('data-i18n-href')).toBe(false);
	});
});

describe('localizedNavigationTarget', () => {
	const nav = (type: 'link' | 'goto' | 'popstate', path: string) =>
		({ type, to: { url: new URL(`http://x${path}`) } }) as Parameters<
			typeof localizedNavigationTarget
		>[0];

	it('re-issues an unprefixed goto() in the active locale', () => {
		expect(localizedNavigationTarget(nav('goto', '/cart?q#h'), 'fr', config)).toBe(
			'/fr/cart?q#h'
		);
		expect(localizedNavigationTarget(nav('goto', '/'), 'fr', config)).toBe('/fr');
	});

	it('lets link clicks through: the DOM is localized, so an unprefixed link is meant', () => {
		// A language switcher's link to the default locale's URL.
		expect(localizedNavigationTarget(nav('link', '/cart'), 'fr', config)).toBeUndefined();
	});

	it('lets back/forward through so the locale follows the history entry', () => {
		expect(
			localizedNavigationTarget(nav('popstate', '/cart'), 'fr', config)
		).toBeUndefined();
	});

	it('lets full-page navigations through (rel=external, data-sveltekit-reload)', () => {
		expect(
			localizedNavigationTarget(nav('link', '/brochure.pdf'), 'fr', config)
		).toBeUndefined();
	});

	it('lets prefixed and default-locale navigations through', () => {
		expect(
			localizedNavigationTarget(nav('link', '/es/cart'), 'fr', config)
		).toBeUndefined();
		expect(
			localizedNavigationTarget(nav('link', '/cart'), 'en', config)
		).toBeUndefined();
	});

	it('does nothing outside path mode', () => {
		const cookie = normalizeConfig({ mode: 'cookie', defaultLocale: 'en', locales: { en: {}, fr: {} } });
		expect(
			localizedNavigationTarget(nav('link', '/cart'), 'fr', cookie)
		).toBeUndefined();
	});
});
