import { createI18n } from '@plcharriere/svelte-i18n';

export const { t, T, translator, setLocale, getCurrentLocale, getLocales, localizeHref, goto, isLoadingLocale } =
	createI18n({
		mode: __APP__ === 'assets' ? 'path' : __APP__,
		defaultLocale: 'en',
		detectLocale: true,
		cookieName: 'lang',
		cookieOptions: { sameSite: 'strict', maxAge: 60 * 60 },
		timeZone: 'Europe/Paris',
		locales: {
			en: { nativeLabel: 'English', domains: ['en.test:5203'], load: () => import('./locales/en') },
			'en-GB': { nativeLabel: 'English (UK)', parent: 'en', load: () => import('./locales/en-GB') },
			fr: { nativeLabel: 'Français', domains: ['fr.test:5203'], load: () => import('./locales/fr') },
			ar: { nativeLabel: 'العربية', rtl: true, load: () => import('./locales/ar') }
		}
	});
