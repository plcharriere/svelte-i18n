import { afterEach, describe, expect, it } from 'vitest';
import {
	getCurrentConfig,
	normalizeConfig,
	peekCurrentConfig,
	setClientTenantConfig,
	setCurrentConfig
} from '../../src/lib/config.ts';
import { getConfigVersion } from '../../src/lib/config-version.svelte.ts';
import type { ClientI18nConfig } from '../../src/lib/types.ts';

// The client-side counterpart of the server's AsyncLocalStorage scope: a multi-tenant page ships a
// serializable ClientI18nConfig, setupI18n adopts it, and client APIs must prefer it over the
// process singleton (the app's own createI18n config).

const singleton = normalizeConfig({ mode: 'path', defaultLocale: 'fr', locales: { fr: {}, en: {} } });

function tenantClientConfig(): ClientI18nConfig {
	const { loaders: _loaders, ...clientConfig } = normalizeConfig({
		mode: 'cookie',
		defaultLocale: 'en',
		locales: { es: { parent: 'en' }, en: {} }
	});
	return clientConfig;
}

afterEach(() => setClientTenantConfig(undefined));

describe('setClientTenantConfig', () => {
	it('takes precedence over the singleton and clears back to it', () => {
		setCurrentConfig(singleton);
		expect(getCurrentConfig().defaultLocale).toBe('fr');

		setClientTenantConfig(tenantClientConfig());
		expect(getCurrentConfig().defaultLocale).toBe('en');
		expect(getCurrentConfig().mode).toBe('cookie');
		expect(getCurrentConfig().locales.es?.parent).toBe('en');
		expect(peekCurrentConfig()?.defaultLocale).toBe('en');

		setClientTenantConfig(undefined);
		expect(getCurrentConfig().defaultLocale).toBe('fr');
	});

	it('keeps the config object identity while the payload is unchanged (dict cache stability)', () => {
		setClientTenantConfig(tenantClientConfig());
		const first = getCurrentConfig();
		// A structurally-equal payload (fresh object, e.g. after invalidateAll) must NOT swap identity.
		setClientTenantConfig(tenantClientConfig());
		expect(getCurrentConfig()).toBe(first);
		// A different payload does.
		const changed = tenantClientConfig();
		changed.defaultLocale = 'es';
		setClientTenantConfig(changed);
		expect(getCurrentConfig()).not.toBe(first);
	});

	it('reconstructs an empty loaders map (the client never loads via loaders)', () => {
		setClientTenantConfig(tenantClientConfig());
		expect(getCurrentConfig().loaders).toEqual({});
	});
});

describe('config version (reactivity marker)', () => {
	it('bumps when the tenant config changes or clears, not on an identical payload', () => {
		setClientTenantConfig(undefined);
		const v0 = getConfigVersion();
		setClientTenantConfig(tenantClientConfig());
		expect(getConfigVersion()).toBe(v0 + 1);
		setClientTenantConfig(tenantClientConfig());
		expect(getConfigVersion()).toBe(v0 + 1);
		setClientTenantConfig(undefined);
		expect(getConfigVersion()).toBe(v0 + 2);
		setClientTenantConfig(undefined);
		expect(getConfigVersion()).toBe(v0 + 2);
	});
});
