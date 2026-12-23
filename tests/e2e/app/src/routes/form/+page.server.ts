import { redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { t } from '../../i18n';
import type { Actions } from './$types';

export const actions: Actions = {
	send: () => ({ message: t('form.done') }),
	leave: () => redirect(303, resolve('/about'))
};
