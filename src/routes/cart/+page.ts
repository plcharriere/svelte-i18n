import { translator } from '../../i18n';
import type { PageLoad } from './$types';

// A universal load runs in the browser before <I18n /> has this page's locale and dictionaries, so
// it translates through translator(), bound to the page's i18n data, rather than the global t().
export const load: PageLoad = async ({ parent }) => {
	const t = translator(await parent());
	return { heading: t('cart.title') };
};
