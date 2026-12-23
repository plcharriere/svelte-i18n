<script lang="ts">
	import { resolve } from '$app/paths';
	import { I18n } from '@plcharriere/svelte-i18n';
	import { getCurrentLocale, getLocales, isLoadingLocale, setLocale, t } from '../i18n';

	let { children } = $props();
	// Kept across navigations, lost by a reload.
	let clicks = $state(0);
</script>

<I18n />

<nav>
	<a id="home" href={resolve('/')}>{t('nav.home')}</a>
	<a id="about" href={resolve('/about')}>{t('nav.about')}</a>
</nav>

{#each getLocales() as { code, nativeLabel } (code)}
	<button id="to-{code}" onclick={() => setLocale(code)}>{nativeLabel}</button>
{/each}
<output id="locale">{getCurrentLocale().code}</output>
<output id="loading">{isLoadingLocale()}</output>
<button id="click" onclick={() => clicks++}>{clicks}</button>

{@render children()}
