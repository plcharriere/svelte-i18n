<script lang="ts">
	import { t } from '../i18n';
</script>

<h1>{t('home.title')}</h1>
<p id="color">{t('home.color')}</p>
<!-- 23:30 UTC: the next day in Paris. -->
<p id="date">{t('home.date', { day: new Date('2026-11-04T23:30:00Z') })}</p>
