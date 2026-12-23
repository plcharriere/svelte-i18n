import { translator } from '../../i18n';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ parent }) => {
	const t = translator(await parent());
	return { title: t('load.title') };
};
