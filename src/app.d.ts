import type { I18nLocals } from '#lib/server.js';

declare global {
	namespace App {
		interface Locals {
			i18n: I18nLocals;
		}
	}
}

export {};
