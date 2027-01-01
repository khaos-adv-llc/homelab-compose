// Everything the host can edit: what it starts as, and what it may contain.
import crypto from 'node:crypto';
import { LANGS } from './i18n.js';
import { isHold, isLamp } from './lamp.js';
import { UserError } from './passes.js';

export const CATEGORIES = ['sights', 'outdoors', 'food', 'family', 'trip'];

const DEFAULTS = (cfg) => ({
  wifiName: cfg.wifiName,
  homeStop: cfg.homeStop,
  hub: { id: '8502996', name: 'Aarau, Bahnhof' },
  destinations: [
    { id: '8502113', name: 'Aarau' }, { id: '8503000', name: 'Zürich HB' }, { id: '8503016', name: 'Zürich Flughafen' },
    { id: '8507000', name: 'Bern' }, { id: '8505000', name: 'Luzern' }, { id: '8500010', name: 'Basel SBB' },
  ],
  saverHalf: 29,
  saverFull: 52,
  passDays: 3,
  passDevices: 4,
  downMbps: 0,
  upMbps: 0,
  hostName: '',
  hostPhone: '',
  lamp: { show: false, entity: '', hold: '', name: { en: 'Lamp', de: 'Lampe', fr: 'Lampe', it: 'Lampada' } },
  title: { en: 'Welcome to Aarau', de: 'Willkommen in Aarau', fr: 'Bienvenue à Aarau', it: 'Benvenuti ad Aarau' },
  intro: {
    en: 'The old town is known for its painted gables. Ours shows you the weather.',
    de: 'Die Altstadt ist für ihre bemalten Dachhimmel bekannt. Unserer zeigt dir das Wetter.',
    fr: 'La vieille ville est connue pour ses pignons peints. Le nôtre vous montre la météo.',
    it: 'Il centro storico è famoso per i suoi frontoni dipinti. Il nostro ti mostra il tempo.',
  },
  notice: { en: '', de: '', fr: '', it: '' },
  house: { en: '', de: '', fr: '', it: '' },
});

const t = (en, de, fr, it) => ({ en, de, fr, it });
// closed: weekdays, 0 is Sunday. season: first and last month. price 0 is free.
const PLACES = [
  {
    category: 'sights', indoor: false, price: '0', closed: [], season: null, hours: '', link: '', stop: { id: '8578643', name: 'Aarau, Holzmarkt' },
    title: t('The old town and its painted gables', 'Altstadt mit bemalten Dachhimmeln', 'La vieille ville et ses pignons peints', 'Il centro storico e i frontoni dipinti'),
    text: t('Look up: the undersides of the roofs are painted with ornaments, trades and coats of arms. The Obertor tower and the arcades along the town stream are a few steps apart.',
      'Schau nach oben: Die Dachuntersichten sind mit Ornamenten, Berufszeichen und Familienwappen bemalt. Der Obertorturm und die Lauben am Stadtbach liegen gleich nebeneinander.',
      'Levez les yeux : le dessous des toits est peint d’ornements, d’emblèmes de métiers et d’armoiries. La tour Obertor et les arcades le long du ruisseau sont à quelques pas.',
      'Alza lo sguardo: la parte inferiore dei tetti è dipinta con ornamenti, mestieri e stemmi. La torre Obertor e i portici lungo il ruscello sono a pochi passi.'),
  },
  {
    category: 'sights', indoor: true, price: 'CHF 17', closed: [1], season: null, hours: '10:00–17:00', link: 'https://www.aargauerkunsthaus.ch/en', stop: { id: '8578642', name: 'Aarau, Kunsthaus' },
    title: t('Aargauer Kunsthaus', 'Aargauer Kunsthaus', 'Aargauer Kunsthaus', 'Aargauer Kunsthaus'),
    text: t('A large collection of Swiss art, plus changing exhibitions. Open until 20:00 on Thursdays, and free from 17:00 that evening. Under 16s are always free.',
      'Eine grosse Sammlung Schweizer Kunst und wechselnde Ausstellungen. Am Donnerstag bis 20 Uhr offen und ab 17 Uhr gratis. Unter 16 Jahren ist der Eintritt immer frei.',
      'Une grande collection d’art suisse et des expositions temporaires. Ouvert jusqu’à 20 h le jeudi, avec entrée libre dès 17 h. Toujours gratuit pour les moins de 16 ans.',
      'Una grande collezione di arte svizzera e mostre temporanee. Il giovedì aperto fino alle 20 e gratis dalle 17. Sempre gratis sotto i 16 anni.'),
  },
  {
    category: 'family', indoor: true, price: 'CHF 12', closed: [1], season: null, hours: '10:00–17:00', link: 'https://naturama.ch/', stop: { id: '8502996', name: 'Aarau, Bahnhof' },
    title: t('Naturama', 'Naturama', 'Naturama', 'Naturama'),
    text: t('The natural history museum of Aargau, with dinosaurs and live animals. Children from 6 to 16 pay CHF 4.',
      'Das Naturmuseum des Aargaus mit Dinosauriern und lebenden Tieren. Kinder von 6 bis 16 Jahren zahlen CHF 4.',
      'Le musée d’histoire naturelle d’Argovie, avec des dinosaures et des animaux vivants. Les enfants de 6 à 16 ans paient CHF 4.',
      'Il museo di storia naturale dell’Argovia, con dinosauri e animali vivi. I bambini da 6 a 16 anni pagano CHF 4.'),
  },
  {
    category: 'sights', indoor: true, price: 'CHF 8', closed: [1], season: null, hours: '', link: '', stop: { id: '8578644', name: 'Aarau, Rathaus' },
    title: t('Stadtmuseum Aarau', 'Stadtmuseum Aarau', 'Stadtmuseum Aarau', 'Stadtmuseum Aarau'),
    text: t('The story of the town, told in and around a medieval tower. Free up to the age of 16.',
      'Die Geschichte der Stadt, erzählt in und um einen mittelalterlichen Turm. Bis 16 Jahre gratis.',
      'L’histoire de la ville, racontée dans et autour d’une tour médiévale. Gratuit jusqu’à 16 ans.',
      'La storia della città, raccontata dentro e intorno a una torre medievale. Gratis fino a 16 anni.'),
  },
  {
    category: 'family', indoor: false, price: '0', closed: [], season: null, hours: '', link: 'https://www.myswitzerland.com/en/experiences/roggenhausen-wildlife-park/', stop: { id: '8589189', name: 'Aarau, Roggenhausen' },
    title: t('Roggenhausen wildlife park', 'Wildpark Roggenhausen', 'Parc animalier Roggenhausen', 'Parco faunistico Roggenhausen'),
    text: t('Deer, wild boar and a big playground at the edge of the forest, with a restaurant. Open all year.',
      'Hirsche, Wildschweine und ein grosser Spielplatz am Waldrand, dazu ein Restaurant. Das ganze Jahr offen.',
      'Cerfs, sangliers et une grande place de jeux à l’orée de la forêt, avec un restaurant. Ouvert toute l’année.',
      'Cervi, cinghiali e un grande parco giochi ai margini del bosco, con un ristorante. Aperto tutto l’anno.'),
  },
  {
    category: 'outdoors', indoor: false, price: '0', closed: [], season: null, hours: '', link: '', stop: { id: '8594930', name: 'Aarau, Kettenbrücke' },
    title: t('Along the Aare', 'Der Aare entlang', 'Au bord de l’Aar', 'Lungo l’Aare'),
    text: t('Start at the Kettenbrücke bridge below the old town and follow the river path for as long as you like.',
      'Starte bei der Kettenbrücke unterhalb der Altstadt und folge dem Uferweg, so lange du magst.',
      'Partez du pont Kettenbrücke, sous la vieille ville, et suivez le chemin au bord de l’eau aussi longtemps que vous voulez.',
      'Parti dal ponte Kettenbrücke, sotto il centro storico, e segui il sentiero lungo il fiume finché vuoi.'),
  },
  {
    category: 'food', indoor: false, price: '', closed: [0, 1, 2, 3, 4, 5], season: null, hours: '', link: '', stop: { id: '8578643', name: 'Aarau, Holzmarkt' },
    title: t('Saturday market on the Graben', 'Samstagsmarkt am Graben', 'Marché du samedi au Graben', 'Mercato del sabato al Graben'),
    text: t('Fruit, vegetables, bread and cheese from the region. Go in the morning.',
      'Obst, Gemüse, Brot und Käse aus der Region. Geh am Morgen hin.',
      'Fruits, légumes, pain et fromage de la région. Allez-y le matin.',
      'Frutta, verdura, pane e formaggio della regione. Vai la mattina.'),
  },
  {
    category: 'sights', indoor: true, price: '', closed: [], season: null, hours: '', link: 'https://www.kiff.ch', stop: { id: '8590138', name: 'Aarau, Delfterstrasse' },
    title: t('KIFF', 'KIFF', 'KIFF', 'KIFF'),
    text: t('Concerts and parties in an old feed factory. The programme is on the website.',
      'Konzerte und Partys in einer alten Futterfabrik. Das Programm steht auf der Website.',
      'Concerts et soirées dans une ancienne fabrique de fourrage. Le programme est sur le site web.',
      'Concerti e feste in una ex fabbrica di mangimi. Il programma è sul sito web.'),
  },
  {
    category: 'trip', indoor: true, price: '', closed: [1], season: [4, 10], hours: '10:00–17:00', link: 'https://www.schloss-lenzburg.ch/', stop: { id: '8502119', name: 'Lenzburg' },
    title: t('Lenzburg Castle', 'Schloss Lenzburg', 'Château de Lenzbourg', 'Castello di Lenzburg'),
    text: t('One of Switzerland’s oldest hilltop castles, with a courtyard, a baroque garden and a museum for children.',
      'Eine der ältesten Höhenburgen der Schweiz, mit Schlosshof, Barockgarten und Kindermuseum.',
      'L’un des plus anciens châteaux perchés de Suisse, avec une cour, un jardin baroque et un musée pour enfants.',
      'Uno dei castelli d’altura più antichi della Svizzera, con cortile, giardino barocco e museo per bambini.'),
  },
  {
    category: 'outdoors', indoor: false, price: '0', closed: [], season: null, hours: '', link: '', stop: { id: '8502893', name: 'Staffelegg, Passhöhe' },
    title: t('Hike to the Wasserflue', 'Wanderung auf die Wasserflue', 'Randonnée à la Wasserflue', 'Escursione alla Wasserflue'),
    text: t('A rocky Jura ridge above Aarau with wide views. Start from the Staffelegg pass and wear proper shoes.',
      'Ein felsiger Juragrat über Aarau mit weiter Aussicht. Starte auf der Staffelegg und trag gute Schuhe.',
      'Une crête rocheuse du Jura au-dessus d’Aarau, avec une vue étendue. Partez du col de la Staffelegg, avec de bonnes chaussures.',
      'Una cresta rocciosa del Giura sopra Aarau, con ampia vista. Parti dal passo della Staffelegg e metti scarpe adatte.'),
  },
  {
    category: 'trip', indoor: true, price: '', closed: [], season: null, hours: '', link: 'https://www.bad-schinznach.ch', stop: { id: '8502116', name: 'Schinznach Bad' },
    title: t('Thermal baths in Bad Schinznach', 'Thermalbad Bad Schinznach', 'Bains thermaux de Bad Schinznach', 'Terme di Bad Schinznach'),
    text: t('Warm pools for a cold or rainy day. Check prices and opening times before you go.',
      'Warme Becken für kalte oder nasse Tage. Prüfe Preise und Öffnungszeiten, bevor du losfährst.',
      'Des bassins chauds pour une journée froide ou pluvieuse. Vérifiez les prix et les horaires avant de partir.',
      'Vasche calde per una giornata fredda o piovosa. Controlla prezzi e orari prima di partire.'),
  },
  {
    category: 'trip', indoor: false, price: '', closed: [], season: null, hours: '', link: '', stop: { id: '8505000', name: 'Luzern' },
    title: t('Lucerne', 'Luzern', 'Lucerne', 'Lucerna'),
    text: t('The wooden Chapel Bridge, the lake and the Alps behind it, all a short walk from the station.',
      'Die hölzerne Kapellbrücke, der See und dahinter die Alpen, alles nah beim Bahnhof.',
      'Le pont de bois de la Chapelle, le lac et les Alpes derrière, tout près de la gare.',
      'Il ponte di legno della Cappella, il lago e le Alpi alle spalle, tutto vicino alla stazione.'),
  },
];

const line = (value, max, label) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length > max) throw new UserError(`${label} can have up to ${max} characters.`);
  return text;
};
const words = (value, max, label) => Object.fromEntries(Object.keys(LANGS).map((lang) => {
  const text = String(value?.[lang] ?? '').replace(/\r\n?/g, '\n').trim();
  if (text.length > max) throw new UserError(`${label} (${LANGS[lang]}) can have up to ${max} characters.`);
  return [lang, text];
}));
const whole = (value, min, max, label) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new UserError(`${label} must be a whole number from ${min} to ${max}.`);
  return value;
};
const stop = (value, label) => {
  if (!/^\d{7}$/.test(value?.id ?? '') || !value.name) throw new UserError(`Choose ${label} from the list.`);
  return { id: value.id, name: line(value.name, 80, 'A stop name') };
};

// Each form saves only its own fields, so two open tabs don't undo each other.
const FORMS = {
  page: (v) => ({
    wifiName: line(v.wifiName, 32, 'The WiFi name') || (() => { throw new UserError('Enter the WiFi name.'); })(),
    title: words(v.title, 60, 'The heading'),
    intro: words(v.intro, 240, 'The introduction'),
    notice: words(v.notice, 240, 'The message'),
    house: words(v.house, 4000, 'House notes'),
    hostName: line(v.hostName, 60, 'The name'),
    hostPhone: line(v.hostPhone, 30, 'The phone number'),
  }),
  travel: (v) => {
    if (!Array.isArray(v.destinations) || v.destinations.length > 10) throw new UserError('You can list up to 10 destinations.');
    return {
      homeStop: stop(v.homeStop, 'your stop'),
      hub: stop(v.hub, 'the main station'),
      destinations: v.destinations.map((d) => stop(d, 'each destination')),
      saverHalf: whole(v.saverHalf, 1, 500, 'The day pass price'),
      saverFull: whole(v.saverFull, 1, 500, 'The day pass price'),
    };
  },
  access: (v) => ({
    passDays: whole(v.passDays, 0, 365, 'Nights'),
    passDevices: whole(v.passDevices, 1, 50, 'The device limit'),
    downMbps: whole(v.downMbps, 0, 10_000, 'The download limit'),
    upMbps: whole(v.upMbps, 0, 10_000, 'The upload limit'),
  }),
  lamp: ({ lamp: v = {} }) => {
    const [entity, hold] = [String(v.entity ?? ''), String(v.hold ?? '')];
    if (entity ? !isLamp(entity) : v.show === true) throw new UserError('Choose a lamp.');
    if (hold && !isHold(hold)) throw new UserError('Choose the switch from the list.');
    const name = words(v.name, 40, 'The name');
    if (!Object.values(name).some(Boolean)) throw new UserError('Give the lamp a name.');
    return { lamp: { show: v.show === true, entity, hold, name } };
  },
};

function checkPlace(v) {
  const title = words(v?.title, 80, 'The name');
  if (!Object.values(title).some(Boolean)) throw new UserError('Give the place a name.');
  if (!CATEGORIES.includes(v.category)) throw new UserError('Choose a category.');
  const link = line(v.link, 300, 'The website');
  if (link && !(URL.canParse(link) && ['https:', 'http:'].includes(new URL(link).protocol))) throw new UserError('The website must start with https://');
  const closed = [...new Set(Array.isArray(v.closed) ? v.closed : [])].map((d) => whole(d, 0, 6, 'A closed day')).sort();
  if (closed.length === 7) throw new UserError('Closed every day? Hide the place instead.');
  const season = v.season ? [whole(v.season[0], 1, 12, 'The first month'), whole(v.season[1], 1, 12, 'The last month')] : null;
  return {
    title, text: words(v.text, 500, 'The description'), category: v.category, indoor: v.indoor === true, hidden: v.hidden === true,
    price: line(v.price, 40, 'The price'), hours: line(v.hours, 60, 'Opening times'), link, closed, season,
    stop: v.stop ? stop(v.stop, 'the nearest stop') : null,
  };
}

export function createContent({ db, cfg }) {
  const defaults = DEFAULTS(cfg);
  if (!db.setting('seeded', false)) {
    db.tx(() => {
      PLACES.forEach((p, i) => db.run('INSERT INTO places VALUES (?, ?, ?)', crypto.randomUUID(), i, JSON.stringify(checkPlace(p))));
      db.setSetting('seeded', true);
    });
  }
  const exists = (id) => { if (!db.get('SELECT 1 FROM places WHERE id = ?', id)) throw new UserError('That place no longer exists.', 404); };

  return {
    settings: () => ({ ...defaults, ...db.setting('page', {}), ...db.setting('travel', {}), ...db.setting('access', {}), ...db.setting('lamp', {}) }),
    save(form, value, actor) {
      if (!Object.hasOwn(FORMS, form)) throw new UserError('Not found.', 404);
      db.setSetting(form, FORMS[form](value ?? {}));
      db.audit(actor, { page: 'changed the guest page', travel: 'changed the travel settings', access: 'changed the access settings', lamp: 'changed the lamp settings' }[form]);
    },
    places: () => db.all('SELECT id, data FROM places ORDER BY position').map((r) => ({ id: r.id, ...JSON.parse(r.data) })),
    savePlace(id, value, actor) {
      const data = checkPlace(value);
      if (id) { exists(id); db.run('UPDATE places SET data = ? WHERE id = ?', JSON.stringify(data), id); } else {
        if (db.get('SELECT COUNT(*) AS n FROM places').n >= 100) throw new UserError('That’s 100 places. Remove one first.');
        db.run('INSERT INTO places SELECT ?, COALESCE(MAX(position), 0) + 1, ? FROM places', crypto.randomUUID(), JSON.stringify(data));
      }
      db.audit(actor, `${id ? 'changed' : 'added'} the place ${data.title.en || Object.values(data.title).find(Boolean)}`);
    },
    removePlace(id, actor) {
      exists(id);
      const { title } = JSON.parse(db.get('SELECT data FROM places WHERE id = ?', id).data);
      db.run('DELETE FROM places WHERE id = ?', id);
      db.audit(actor, `removed the place ${title.en || Object.values(title).find(Boolean)}`);
    },
    movePlace(id, step) {
      exists(id);
      const ids = db.all('SELECT id FROM places ORDER BY position').map((r) => r.id);
      const at = ids.indexOf(id);
      const to = Math.min(ids.length - 1, Math.max(0, at + (step < 0 ? -1 : 1)));
      ids.splice(to, 0, ...ids.splice(at, 1));
      db.tx(() => ids.forEach((x, i) => db.run('UPDATE places SET position = ? WHERE id = ?', i, x)));
    },
  };
}
