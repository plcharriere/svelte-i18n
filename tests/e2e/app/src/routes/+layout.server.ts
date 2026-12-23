import { getI18nPageData } from '@plcharriere/svelte-i18n/server';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = (event) => ({ i18n: getI18nPageData(event) });
