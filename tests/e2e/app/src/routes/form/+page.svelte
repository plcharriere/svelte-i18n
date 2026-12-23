<script lang="ts">
	import { enhance } from '$app/forms';
	import { t } from '../../i18n';

	let { form } = $props();
</script>

<h1>{t('form.title')}</h1>
<output id="message">{form?.message}</output>
<form method="post" action="/form?/send">
	<button id="plain">plain</button>
	<button id="plain-leave" formaction="/form?/leave">leave</button>
</form>
<form method="post" action="/form?/send" use:enhance>
	<button id="enhanced">enhanced</button>
	<button id="enhanced-leave" formaction="/form?/leave">leave</button>
</form>
