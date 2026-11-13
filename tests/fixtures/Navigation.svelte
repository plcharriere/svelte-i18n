<!-- A root layout as SvelteKit renders it: <I18n /> above the current page, which the page data
     picks, so a navigation swaps the page and its dictionaries in one update. -->
<script lang="ts">
	import { page } from '$app/state';
	import I18n from '../../src/lib/I18n.svelte';
	import { t } from '../../src/lib/t.svelte.ts';
	import Home from './NavigationHome.svelte';
	import Login from './NavigationLogin.svelte';

	const route = $derived((page.data as { route?: string }).route);
</script>

<I18n />
<nav id="nav">{t('nav.home')}</nav>
<main>
	{#if route === 'home'}
		<Home />
	{:else}
		<Login />
	{/if}
</main>
