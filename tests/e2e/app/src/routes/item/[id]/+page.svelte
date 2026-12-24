<script lang="ts">
	import { page } from '$app/state';
	import { t } from '../../../i18n';
</script>

<h1>{t('about.title')} {page.params.id} {page.url.searchParams.get('sort')}</h1>
