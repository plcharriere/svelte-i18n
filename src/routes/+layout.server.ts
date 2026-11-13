import { getI18nPageData } from '#lib/server.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = (event) => ({ i18n: getI18nPageData(event) });
