<script lang="ts">
	import { page } from '$app/state';
	import { t } from '../../../i18n';

	let { data } = $props();
</script>

<h1>{t('about.title')} {page.params.id} {page.url.searchParams.get('sort')}</h1>
<p id="served">{data.title}</p>
