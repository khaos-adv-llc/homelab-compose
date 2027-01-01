// The guest pages in four languages. Swiss spelling: "ss", never "ß".
export const LANGS = { en: 'English', de: 'Deutsch', fr: 'Français', it: 'Italiano' };
const LOCALE = { en: 'en-GB', de: 'de-CH', fr: 'fr-CH', it: 'it-CH' };

// The device's own language order decides; English when it asks for none of ours.
export function pickLang(header, chosen) {
  if (Object.hasOwn(LANGS, chosen ?? '')) return chosen;
  return String(header ?? '').slice(0, 300).split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const q = Number(params.map((p) => p.trim()).find((p) => p.startsWith('q='))?.slice(2) ?? 1);
      return { lang: tag.split('-')[0], q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((x) => x.q > 0 && Object.hasOwn(LANGS, x.lang))
    .sort((a, b) => b.q - a.q || a.i - b.i)[0]?.lang ?? 'en';
}

// Text the host wrote: this language, else English, else whatever there is.
export const pick = (text, lang) => text?.[lang] || text?.en || Object.values(text ?? {}).find(Boolean) || '';

export const fmt = (lang) => {
  const on = (options) => { const f = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: 'Europe/Zurich', ...options }); return (d) => f.format(typeof d === 'string' && d.length === 10 ? new Date(`${d}T12:00:00Z`) : new Date(d)); };
  return {
    clock: on({ hour: '2-digit', minute: '2-digit', hour12: false }),
    weekday: on({ weekday: 'long' }),
    short: (d) => on({ weekday: 'short' })(d).replace('.', '').slice(0, 3),
    day: on({ weekday: 'long', day: 'numeric', month: 'long' }),
    month: (n) => on({ month: 'long' })(`2027-${String(n).padStart(2, '0')}-15`),
    // 0 is Sunday, as in Date; 3 January 2027 is one.
    dayName: (n) => on({ weekday: 'long' })(`2027-01-0${3 + n}`),
    list: (items) => new Intl.ListFormat(LOCALE[lang], { type: 'conjunction' }).format(items),
    chf: (n) => `CHF ${n.toFixed(2)}`,
  };
};

const en = {
  dayPassUrl: 'https://www.sbb.ch/en/offers/saver-day-pass',
  skip: 'Skip to content', language: 'Language',
  // joining
  codeLabel: 'Guest code', codeHint: 'Your host gave you this code. It works on all your devices.',
  connect: 'Connect', connecting: 'Connecting…',
  knownTitle: 'Welcome back', knownText: 'This device still has a valid guest pass.',
  onlineNow: (wifi) => `You’re online with ${wifi}.`, keep: 'You can open this page again at',
  awayNow: 'You’re looking at the guest page from outside the guest WiFi.',
  previewNow: 'Preview. Guests see this once they’re connected.',
  privacy: 'We keep this device’s name and network address with your guest pass, and delete them when the pass ends.',
  errors: {
    empty: 'Enter your guest code to connect.',
    wrong: 'That code isn’t right. Check it with your host and try again.',
    ended: 'That guest pass has ended. Ask your host for a new one.',
    full: 'This guest pass is already in use on as many devices as it allows. Ask your host to raise the limit.',
    slow: 'Too many wrong codes. Wait ten minutes, then try again.',
    notfound: 'The WiFi hasn’t recognised this device yet. Wait a few seconds and press Connect again.',
    away: 'This device isn’t on the guest WiFi. Join it first, then try again.',
    gateway: 'The router isn’t answering. Try again in a minute.',
  },
  // weather
  weatherTitle: 'This week’s weather', kinds: { sun: 'sunny', partly: 'partly cloudy', cloud: 'cloudy', fog: 'foggy', rain: 'rain', snow: 'snow', storm: 'thunderstorms' },
  nowIs: (t, k) => `${t}° and ${k} right now.`, best: (d) => `Best day to be outside: ${d}.`, bestToday: 'Today is the best day to be outside.',
  weatherDay: (d, k, hi, lo, r) => `${d}: ${k}, ${lo}° to ${hi}°, ${r}% chance of rain or snow`, today: 'Today', noWeather: 'The forecast isn’t available right now.',
  // buses
  busTitle: (s) => `Next buses from ${s}`, towards: (h) => `To ${h}`, others: 'Other direction', bus: 'Line', nowShort: 'now', min: 'min', late: (n) => `${n} min late`,
  rideTime: (n) => `${n} min ride`, noBus: 'No departures in the next few hours.', busDown: 'Live departures aren’t available right now.',
  // tickets
  tripTitle: 'Train and bus tickets', tripIntro: 'Find a connection, see the normal price and buy the ticket from SBB.',
  there: 'From here', backHere: 'Back here', to: 'Where to?', fromWhere: 'Where from?', popular: 'Popular', date: 'Date', time: 'Leave at',
  half: 'I have a Half Fare Travelcard', both: 'I need a return ticket', search: 'Show connections', searching: 'Looking for connections…',
  noStop: (q) => `No stop called “${q}”. Check the spelling.`, sameStop: 'You’re already there. Choose another stop.', noTrip: 'No connections found for that time.', tripDown: 'The timetable isn’t answering. Try again in a minute.', badDate: 'Choose a date from today on.',
  tripHead: (a, b) => `${a} to ${b}`, duration: (h, m) => (h ? `${h} h ${m} min` : `${m} min`), changes: (n) => (n === 0 ? 'direct' : n === 1 ? '1 change' : `${n} changes`),
  platform: (p) => `platform ${p}`, buy: 'Buy from SBB', perWay: 'one way', noFare: 'Price at SBB',
  priceHead: (p, back) => `The normal price is ${p}${back ? ' there and back' : ' one way'}.`, priceVaries: 'Some of these connections cost more.',
  priceOnly: 'For a short trip like this, that’s the ticket to buy.',
  cheaper: 'You may pay less:',
  supersaver: ['Supersaver ticket', 'Up to 50% off, if SBB has one for the exact connection you take. “Buy from SBB” shows it. You have to take that connection, and it usually can’t be refunded.'],
  dayPass: ['Saver Day Pass', (total, from) => `All of Switzerland for a day. Buy it if it costs less than ${total} on your date. Prices start at ${from} and rise as the day gets closer.`],
  dayPassLate: 'Saver Day Passes are sold until the day before, so this only works for a later date.', dayPassLink: 'Check the day pass price',
  sbbDefault: (half) => (half ? 'On SBB’s page, check that “Half Fare Travelcard” is selected.' : 'SBB’s page assumes you have a Half Fare Travelcard. Change that under the passenger, or the price will look too low.'),
  // places
  placesTitle: 'Things to do', wetToday: 'It’s wet today, so the indoor ones come first.', all: 'All',
  cats: { sights: 'Sights', outdoors: 'Outdoors', food: 'Food and drink', family: 'Families', trip: 'Day trips' }, indoor: 'Indoors', outdoor: 'Outdoors',
  free: 'Free', closedToday: 'Closed today', season: (a, b) => `Open ${a} to ${b}`, closedOn: (d) => `Closed on ${d}`, onlyOn: (d) => `Only on ${d}`, website: 'Website', go: 'How to get there', noPlaces: 'Nothing here yet.',
  events: 'What’s on in Aarau', checkHours: 'Check opening times on the website before you set off.',
  // house
  lampDown: 'The lamp isn’t answering right now.', lampFailed: 'The lamp didn’t respond. Try again in a moment.', lampOn: 'On', lampOff: 'Off', brightness: 'Brightness', dimBright: ['Dim', 'Bright'], warmth: 'Colour', warmCool: ['Warm', 'Cool'],
  houseTitle: 'Good to know', contact: 'Your host', emergency: 'Emergency numbers', numbers: [['112', 'All emergencies'], ['144', 'Ambulance'], ['117', 'Police'], ['118', 'Fire']],
  sources: 'Weather: Open-Meteo. Timetable and fares: transport.opendata.ch and opentransportdata.swiss. Fares are for one adult in 2nd class and not binding.',
};

const de = {
  dayPassUrl: 'https://www.sbb.ch/de/angebote/spartageskarte',
  skip: 'Zum Inhalt', language: 'Sprache',
  codeLabel: 'Gästecode', codeHint: 'Den Code hast du von deinen Gastgebern. Er gilt für alle deine Geräte.',
  connect: 'Verbinden', connecting: 'Wird verbunden …',
  knownTitle: 'Willkommen zurück', knownText: 'Dieses Gerät hat noch einen gültigen Gästepass.',
  onlineNow: (wifi) => `Du bist mit ${wifi} online.`, keep: 'Diese Seite findest du jederzeit unter',
  awayNow: 'Du siehst die Gästeseite von ausserhalb des Gäste-WLANs.',
  previewNow: 'Vorschau. Das sehen Gäste, sobald sie verbunden sind.',
  privacy: 'Wir speichern Name und Netzwerkadresse dieses Geräts zu deinem Gästepass und löschen sie, wenn der Pass endet.',
  errors: {
    empty: 'Gib deinen Gästecode ein, um dich zu verbinden.',
    wrong: 'Dieser Code stimmt nicht. Frag deine Gastgeber und versuch es noch einmal.',
    ended: 'Dieser Gästepass ist abgelaufen. Frag deine Gastgeber nach einem neuen.',
    full: 'Dieser Gästepass wird schon auf so vielen Geräten genutzt, wie er erlaubt. Bitte deine Gastgeber, das Limit zu erhöhen.',
    slow: 'Zu viele falsche Codes. Warte zehn Minuten und versuch es dann noch einmal.',
    notfound: 'Das WLAN hat dieses Gerät noch nicht erkannt. Warte ein paar Sekunden und tippe noch einmal auf Verbinden.',
    away: 'Dieses Gerät ist nicht im Gäste-WLAN. Verbinde dich zuerst damit und versuch es dann noch einmal.',
    gateway: 'Der Router antwortet nicht. Versuch es in einer Minute noch einmal.',
  },
  weatherTitle: 'Das Wetter diese Woche', kinds: { sun: 'sonnig', partly: 'teilweise bewölkt', cloud: 'bewölkt', fog: 'neblig', rain: 'regnerisch', snow: 'Schnee', storm: 'Gewitter' },
  nowIs: (t, k) => `Gerade ${t}°, ${k}.`, best: (d) => `Bester Tag für draussen: ${d}.`, bestToday: 'Heute ist der beste Tag für draussen.',
  weatherDay: (d, k, hi, lo, r) => `${d}: ${k}, ${lo}° bis ${hi}°, ${r}% Niederschlagsrisiko`, today: 'Heute', noWeather: 'Die Prognose ist gerade nicht verfügbar.',
  busTitle: (s) => `Nächste Busse ab ${s}`, towards: (h) => `Nach ${h}`, others: 'Andere Richtung', bus: 'Linie', nowShort: 'jetzt', min: 'Min.', late: (n) => `${n} Min. verspätet`,
  rideTime: (n) => `${n} Min. Fahrt`, noBus: 'Keine Abfahrten in den nächsten Stunden.', busDown: 'Die Abfahrten sind gerade nicht verfügbar.',
  tripTitle: 'Billette für Bahn und Bus', tripIntro: 'Verbindung suchen, normalen Preis sehen und das Billett bei der SBB kaufen.',
  there: 'Von hier', backHere: 'Zurück hierher', to: 'Wohin?', fromWhere: 'Von wo?', popular: 'Beliebt', date: 'Datum', time: 'Abfahrt ab',
  half: 'Ich habe ein Halbtax', both: 'Ich brauche auch die Rückfahrt', search: 'Verbindungen zeigen', searching: 'Verbindungen werden gesucht …',
  noStop: (q) => `Keine Haltestelle namens «${q}» gefunden. Prüfe die Schreibweise.`, sameStop: 'Da bist du schon. Wähle eine andere Haltestelle.', noTrip: 'Keine Verbindungen für diese Zeit gefunden.', tripDown: 'Der Fahrplan antwortet nicht. Versuch es in einer Minute noch einmal.', badDate: 'Wähle ein Datum ab heute.',
  tripHead: (a, b) => `${a} nach ${b}`, duration: (h, m) => (h ? `${h} Std. ${m} Min.` : `${m} Min.`), changes: (n) => (n === 0 ? 'direkt' : `${n}-mal umsteigen`),
  platform: (p) => `Gleis ${p}`, buy: 'Bei der SBB kaufen', perWay: 'einfach', noFare: 'Preis bei der SBB',
  priceHead: (p, back) => `Der normale Preis ist ${p}${back ? ' hin und zurück' : ' für eine Fahrt'}.`, priceVaries: 'Einige dieser Verbindungen kosten mehr.',
  priceOnly: 'Für so eine kurze Fahrt ist das das richtige Billett.',
  cheaper: 'Vielleicht geht es günstiger:',
  supersaver: ['Sparbillett', 'Bis zu 50% günstiger, wenn die SBB eines für genau deine Verbindung hat. «Bei der SBB kaufen» zeigt es an. Du musst diese Verbindung nehmen, und eine Erstattung gibt es meist nicht.'],
  dayPass: ['Spartageskarte', (total, from) => `Einen Tag lang durch die ganze Schweiz. Sie lohnt sich, wenn sie an deinem Datum weniger als ${total} kostet. Die Preise beginnen bei ${from} und steigen, je näher der Tag rückt.`],
  dayPassLate: 'Spartageskarten gibt es nur bis zum Vortag, das geht also erst für ein späteres Datum.', dayPassLink: 'Preis der Spartageskarte prüfen',
  sbbDefault: (half) => (half ? 'Prüfe auf der SBB-Seite, ob «Halbtax» ausgewählt ist.' : 'Die SBB-Seite geht davon aus, dass du ein Halbtax hast. Ändere das bei der reisenden Person, sonst wirkt der Preis zu tief.'),
  placesTitle: 'Was du unternehmen kannst', wetToday: 'Heute ist es nass, darum steht zuerst, was drinnen ist.', all: 'Alle',
  cats: { sights: 'Sehenswertes', outdoors: 'Draussen', food: 'Essen und Trinken', family: 'Für Familien', trip: 'Tagesausflüge' }, indoor: 'Drinnen', outdoor: 'Draussen',
  free: 'Gratis', closedToday: 'Heute geschlossen', season: (a, b) => `Offen ${a} bis ${b}`, closedOn: (d) => `Geschlossen: ${d}`, onlyOn: (d) => `Nur am ${d}`, website: 'Website', go: 'So kommst du hin', noPlaces: 'Hier gibt es noch nichts.',
  events: 'Veranstaltungen in Aarau', checkHours: 'Prüfe die Öffnungszeiten auf der Website, bevor du losgehst.',
  lampDown: 'Die Lampe antwortet gerade nicht.', lampFailed: 'Die Lampe hat nicht reagiert. Versuch es gleich noch einmal.', lampOn: 'Ein', lampOff: 'Aus', brightness: 'Helligkeit', dimBright: ['Dunkler', 'Heller'], warmth: 'Lichtfarbe', warmCool: ['Warm', 'Kühl'],
  houseTitle: 'Gut zu wissen', contact: 'Deine Gastgeber', emergency: 'Notrufnummern', numbers: [['112', 'Alle Notfälle'], ['144', 'Sanität'], ['117', 'Polizei'], ['118', 'Feuerwehr']],
  sources: 'Wetter: Open-Meteo. Fahrplan und Preise: transport.opendata.ch und opentransportdata.swiss. Preise für eine erwachsene Person in der 2. Klasse, unverbindlich.',
};

const fr = {
  dayPassUrl: 'https://www.sbb.ch/fr/offres/carte-journaliere-degriffee',
  skip: 'Aller au contenu', language: 'Langue',
  codeLabel: 'Code invité', codeHint: 'Votre hôte vous a donné ce code. Il fonctionne sur tous vos appareils.',
  connect: 'Se connecter', connecting: 'Connexion…',
  knownTitle: 'Content de vous revoir', knownText: 'Le pass invité de cet appareil est encore valable.',
  onlineNow: (wifi) => `Vous êtes en ligne avec ${wifi}.`, keep: 'Retrouvez cette page à tout moment sur',
  awayNow: 'Vous consultez la page des invités depuis l’extérieur du WiFi invité.',
  previewNow: 'Aperçu. Voici ce que voient les invités une fois connectés.',
  privacy: 'Nous conservons le nom et l’adresse réseau de cet appareil avec votre pass invité, puis les supprimons à la fin du pass.',
  errors: {
    empty: 'Saisissez votre code invité pour vous connecter.',
    wrong: 'Ce code n’est pas correct. Vérifiez-le auprès de votre hôte et réessayez.',
    ended: 'Ce pass invité est terminé. Demandez-en un nouveau à votre hôte.',
    full: 'Ce pass invité est déjà utilisé sur le nombre maximal d’appareils. Demandez à votre hôte d’augmenter la limite.',
    slow: 'Trop de codes erronés. Attendez dix minutes, puis réessayez.',
    notfound: 'Le WiFi n’a pas encore reconnu cet appareil. Attendez quelques secondes et appuyez de nouveau sur Se connecter.',
    away: 'Cet appareil n’est pas sur le WiFi invité. Rejoignez-le d’abord, puis réessayez.',
    gateway: 'Le routeur ne répond pas. Réessayez dans une minute.',
  },
  weatherTitle: 'La météo de la semaine', kinds: { sun: 'ensoleillé', partly: 'partiellement nuageux', cloud: 'nuageux', fog: 'brouillard', rain: 'pluie', snow: 'neige', storm: 'orages' },
  nowIs: (t, k) => `En ce moment : ${t}°, ${k}.`, best: (d) => `Le meilleur jour pour sortir : ${d}.`, bestToday: 'Aujourd’hui est le meilleur jour pour sortir.',
  weatherDay: (d, k, hi, lo, r) => `${d} : ${k}, de ${lo}° à ${hi}°, ${r} % de risque de précipitations`, today: 'Aujourd’hui', noWeather: 'Les prévisions ne sont pas disponibles pour le moment.',
  busTitle: (s) => `Prochains bus depuis ${s}`, towards: (h) => `Vers ${h}`, others: 'Autre direction', bus: 'Ligne', nowShort: 'maintenant', min: 'min', late: (n) => `${n} min de retard`,
  rideTime: (n) => `${n} min de trajet`, noBus: 'Aucun départ dans les prochaines heures.', busDown: 'Les départs en direct ne sont pas disponibles pour le moment.',
  tripTitle: 'Billets de train et de bus', tripIntro: 'Trouvez une correspondance, voyez le prix normal et achetez le billet auprès des CFF.',
  there: 'Depuis ici', backHere: 'Retour ici', to: 'Où allez-vous ?', fromWhere: 'D’où partez-vous ?', popular: 'Populaires', date: 'Date', time: 'Départ dès',
  half: 'J’ai un abonnement demi-tarif', both: 'Il me faut aussi le retour', search: 'Voir les liaisons', searching: 'Recherche des liaisons…',
  noStop: (q) => `Aucun arrêt nommé « ${q} ». Vérifiez l’orthographe.`, sameStop: 'Vous y êtes déjà. Choisissez un autre arrêt.', noTrip: 'Aucune liaison trouvée pour cette heure.', tripDown: 'L’horaire ne répond pas. Réessayez dans une minute.', badDate: 'Choisissez une date à partir d’aujourd’hui.',
  tripHead: (a, b) => `${a} à ${b}`, duration: (h, m) => (h ? `${h} h ${m} min` : `${m} min`), changes: (n) => (n === 0 ? 'direct' : n === 1 ? '1 changement' : `${n} changements`),
  platform: (p) => `voie ${p}`, buy: 'Acheter aux CFF', perWay: 'aller simple', noFare: 'Prix auprès des CFF',
  priceHead: (p, back) => `Le prix normal est de ${p}${back ? ' aller-retour' : ' pour un aller simple'}.`, priceVaries: 'Certaines de ces liaisons coûtent plus cher.',
  priceOnly: 'Pour un trajet aussi court, c’est le billet à prendre.',
  cheaper: 'Vous pourriez payer moins :',
  supersaver: ['Billet dégriffé', 'Jusqu’à 50 % de réduction, si les CFF en proposent un pour votre liaison précise. « Acheter aux CFF » l’affiche. Vous devez prendre cette liaison, et il n’est généralement pas remboursable.'],
  dayPass: ['Carte journalière dégriffée', (total, from) => `Toute la Suisse pendant une journée. Elle vaut la peine si elle coûte moins de ${total} à votre date. Les prix commencent à ${from} et augmentent à l’approche du jour.`],
  dayPassLate: 'Les cartes journalières dégriffées se vendent jusqu’à la veille : ce n’est possible que pour une date ultérieure.', dayPassLink: 'Vérifier le prix de la carte',
  sbbDefault: (half) => (half ? 'Sur la page des CFF, vérifiez que « Demi-tarif » est sélectionné.' : 'La page des CFF suppose que vous avez le demi-tarif. Modifiez-le pour le voyageur, sinon le prix paraîtra trop bas.'),
  placesTitle: 'À faire', wetToday: 'Le temps est humide aujourd’hui : les activités à l’intérieur viennent en premier.', all: 'Tout',
  cats: { sights: 'À voir', outdoors: 'En plein air', food: 'Manger et boire', family: 'En famille', trip: 'Excursions' }, indoor: 'À l’intérieur', outdoor: 'En plein air',
  free: 'Gratuit', closedToday: 'Fermé aujourd’hui', season: (a, b) => `Ouvert de ${a} à ${b}`, closedOn: (d) => `Fermé le ${d}`, onlyOn: (d) => `Seulement le ${d}`, website: 'Site web', go: 'Comment y aller', noPlaces: 'Rien ici pour l’instant.',
  events: 'Agenda d’Aarau', checkHours: 'Vérifiez les horaires sur le site web avant de partir.',
  lampDown: 'La lampe ne répond pas pour le moment.', lampFailed: 'La lampe n’a pas réagi. Réessayez dans un instant.', lampOn: 'Allumée', lampOff: 'Éteinte', brightness: 'Luminosité', dimBright: ['Faible', 'Forte'], warmth: 'Teinte', warmCool: ['Chaude', 'Froide'],
  houseTitle: 'Bon à savoir', contact: 'Votre hôte', emergency: 'Numéros d’urgence', numbers: [['112', 'Toutes les urgences'], ['144', 'Ambulance'], ['117', 'Police'], ['118', 'Pompiers']],
  sources: 'Météo : Open-Meteo. Horaires et prix : transport.opendata.ch et opentransportdata.swiss. Prix pour un adulte en 2e classe, sans engagement.',
};

const it = {
  dayPassUrl: 'https://www.sbb.ch/it/offerte/carta-giornaliera-risparmio',
  skip: 'Vai al contenuto', language: 'Lingua',
  codeLabel: 'Codice ospite', codeHint: 'Il codice te l’ha dato chi ti ospita. Funziona su tutti i tuoi dispositivi.',
  connect: 'Connetti', connecting: 'Connessione…',
  knownTitle: 'Che bello rivederti', knownText: 'Questo dispositivo ha ancora un pass ospite valido.',
  onlineNow: (wifi) => `Sei online con ${wifi}.`, keep: 'Puoi riaprire questa pagina all’indirizzo',
  awayNow: 'Stai guardando la pagina degli ospiti da fuori del WiFi ospiti.',
  previewNow: 'Anteprima. Gli ospiti vedono questo una volta connessi.',
  privacy: 'Conserviamo il nome e l’indirizzo di rete di questo dispositivo insieme al tuo pass ospite e li cancelliamo quando il pass termina.',
  errors: {
    empty: 'Inserisci il codice ospite per connetterti.',
    wrong: 'Il codice non è corretto. Controllalo con chi ti ospita e riprova.',
    ended: 'Questo pass ospite è scaduto. Chiedine uno nuovo a chi ti ospita.',
    full: 'Questo pass ospite è già in uso sul numero massimo di dispositivi. Chiedi a chi ti ospita di aumentare il limite.',
    slow: 'Troppi codici errati. Aspetta dieci minuti e riprova.',
    notfound: 'Il WiFi non ha ancora riconosciuto questo dispositivo. Aspetta qualche secondo e premi di nuovo Connetti.',
    away: 'Questo dispositivo non è sul WiFi ospiti. Collegati prima a quella rete e riprova.',
    gateway: 'Il router non risponde. Riprova tra un minuto.',
  },
  weatherTitle: 'Il tempo della settimana', kinds: { sun: 'soleggiato', partly: 'parzialmente nuvoloso', cloud: 'nuvoloso', fog: 'nebbia', rain: 'pioggia', snow: 'neve', storm: 'temporali' },
  nowIs: (t, k) => `In questo momento: ${t}°, ${k}.`, best: (d) => `Il giorno migliore per stare fuori: ${d}.`, bestToday: 'Oggi è il giorno migliore per stare fuori.',
  weatherDay: (d, k, hi, lo, r) => `${d}: ${k}, da ${lo}° a ${hi}°, ${r}% di probabilità di precipitazioni`, today: 'Oggi', noWeather: 'Le previsioni non sono disponibili al momento.',
  busTitle: (s) => `Prossimi autobus da ${s}`, towards: (h) => `Per ${h}`, others: 'Altra direzione', bus: 'Linea', nowShort: 'ora', min: 'min', late: (n) => `${n} min di ritardo`,
  rideTime: (n) => `${n} min di viaggio`, noBus: 'Nessuna partenza nelle prossime ore.', busDown: 'Le partenze in tempo reale non sono disponibili al momento.',
  tripTitle: 'Biglietti per treno e autobus', tripIntro: 'Trova un collegamento, guarda il prezzo normale e compra il biglietto dalle FFS.',
  there: 'Da qui', backHere: 'Ritorno qui', to: 'Dove vai?', fromWhere: 'Da dove parti?', popular: 'Più richiesti', date: 'Data', time: 'Partenza dalle',
  half: 'Ho un abbonamento metà prezzo', both: 'Mi serve anche il ritorno', search: 'Mostra i collegamenti', searching: 'Ricerca dei collegamenti…',
  noStop: (q) => `Nessuna fermata chiamata «${q}». Controlla come è scritta.`, sameStop: 'Sei già lì. Scegli un’altra fermata.', noTrip: 'Nessun collegamento trovato per quell’ora.', tripDown: 'L’orario non risponde. Riprova tra un minuto.', badDate: 'Scegli una data da oggi in poi.',
  tripHead: (a, b) => `Da ${a} a ${b}`, duration: (h, m) => (h ? `${h} h ${m} min` : `${m} min`), changes: (n) => (n === 0 ? 'diretto' : n === 1 ? '1 cambio' : `${n} cambi`),
  platform: (p) => `binario ${p}`, buy: 'Compra dalle FFS', perWay: 'solo andata', noFare: 'Prezzo dalle FFS',
  priceHead: (p, back) => `Il prezzo normale è ${p}${back ? ' andata e ritorno' : ' per la sola andata'}.`, priceVaries: 'Alcuni di questi collegamenti costano di più.',
  priceOnly: 'Per un viaggio così breve, è il biglietto giusto.',
  cheaper: 'Forse puoi spendere meno:',
  supersaver: ['Biglietto risparmio', 'Fino al 50% di sconto, se le FFS ne hanno uno per il tuo collegamento esatto. «Compra dalle FFS» lo mostra. Devi prendere quel collegamento e di solito non è rimborsabile.'],
  dayPass: ['Carta giornaliera risparmio', (total, from) => `Tutta la Svizzera per un giorno. Conviene se nella tua data costa meno di ${total}. I prezzi partono da ${from} e salgono man mano che il giorno si avvicina.`],
  dayPassLate: 'Le carte giornaliere risparmio si vendono fino al giorno prima, quindi vale solo per una data successiva.', dayPassLink: 'Controlla il prezzo della carta',
  sbbDefault: (half) => (half ? 'Sulla pagina delle FFS controlla che sia selezionato «Metà prezzo».' : 'La pagina delle FFS dà per scontato che tu abbia il metà prezzo. Cambialo per il passeggero, altrimenti il prezzo sembrerà troppo basso.'),
  placesTitle: 'Cosa fare', wetToday: 'Oggi è bagnato, quindi prima trovi le attività al coperto.', all: 'Tutto',
  cats: { sights: 'Da vedere', outdoors: 'All’aperto', food: 'Mangiare e bere', family: 'Per famiglie', trip: 'Gite' }, indoor: 'Al coperto', outdoor: 'All’aperto',
  free: 'Gratis', closedToday: 'Oggi chiuso', season: (a, b) => `Aperto da ${a} a ${b}`, closedOn: (d) => `Chiuso: ${d}`, onlyOn: (d) => `Solo: ${d}`, website: 'Sito web', go: 'Come arrivarci', noPlaces: 'Qui non c’è ancora nulla.',
  events: 'Eventi ad Aarau', checkHours: 'Controlla gli orari sul sito web prima di partire.',
  lampDown: 'La lampada non risponde al momento.', lampFailed: 'La lampada non ha reagito. Riprova tra poco.', lampOn: 'Accesa', lampOff: 'Spenta', brightness: 'Luminosità', dimBright: ['Bassa', 'Alta'], warmth: 'Tonalità', warmCool: ['Calda', 'Fredda'],
  houseTitle: 'Buono a sapersi', contact: 'Chi ti ospita', emergency: 'Numeri di emergenza', numbers: [['112', 'Tutte le emergenze'], ['144', 'Ambulanza'], ['117', 'Polizia'], ['118', 'Pompieri']],
  sources: 'Meteo: Open-Meteo. Orari e prezzi: transport.opendata.ch e opentransportdata.swiss. Prezzi per un adulto in 2ª classe, non vincolanti.',
};

export const T = { en, de, fr, it };
