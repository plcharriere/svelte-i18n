import type { I18nLocals } from '@plcharriere/svelte-i18n/server';

declare global {
	const __APP__: 'path' | 'cookie' | 'domain' | 'assets';
	namespace App {
		interface Locals {
			i18n: I18nLocals;
		}
	}
}

export {};
