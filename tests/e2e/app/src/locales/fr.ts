import { schema, typed } from '@plcharriere/svelte-i18n';

export default schema({
	nav: { home: 'Accueil', about: 'À propos' },
	home: { title: 'Bienvenue', color: 'Couleur', date: typed<{ day: Date }>('{day, date, ::yMMMd}') },
	about: { title: 'Qui sommes-nous' },
	links: { title: 'Liens' },
	form: { title: 'Formulaire', done: 'Envoyé' },
	goto: { title: 'Aller' },
	load: { title: 'Chargé' },
	rich: {
		cart: typed<{ count: number }>(
			"Pour acheter <b>{count, plural, one {# article} other {# articles}}</b>, acceptez l'<terms>accord</terms>.<br>Merci <icon/>"
		)
	},
	error: { title: 'Pas ici' },
	unused: { text: 'UNUSED-FR' }
});
