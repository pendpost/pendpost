// report-words.mjs - the words, dates and numbers on the paper of a report, English and Swiss German.
// The reader is the client: no word of pendpost's own, and nothing that asks them to do something.
import { errorBody } from './util.mjs';

const NAMES = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', youtube: 'YouTube', x: 'X', reddit: 'Reddit', mastodon: 'Mastodon', nostr: 'Nostr', pinterest: 'Pinterest', gbp: 'Google', ghost: 'Ghost', telegram: 'Telegram', bluesky: 'Bluesky', tiktok: 'TikTok', discord: 'Discord', wordpress: 'WordPress' };
export const nameOf = (platform) => NAMES[platform] || platform;

const REGION = { 'Europe/Zurich': 'CH', 'Europe/Vienna': 'AT', 'Europe/Berlin': 'DE', 'Europe/London': 'GB' };
// The language of the paper and how it writes a number: the project's own form where the language is the same.
export function formOf(language, locale, zone) {
  const own = typeof locale === 'string' && locale.trim() ? locale.trim() : 'en';
  const lang = language === 'de' || (language !== 'en' && own.toLowerCase().startsWith('de')) ? 'de' : 'en';
  if (own.toLowerCase().startsWith(`${lang}-`)) { try { new Intl.NumberFormat(own); return { lang, tag: own }; } catch { /* an unknown region */ } }
  return { lang, tag: REGION[zone] ? `${lang}-${REGION[zone]}` : lang === 'de' ? 'de-CH' : 'en-US' };
}

const EN = {
  part: { words: 'Your words', sum: 'In one sentence', networks: 'Networks', followers: 'Followers', best: 'Best posts', worked: 'Worked best', came: 'What came in', posts: 'Every post' },
  under: { networks: ({ days }) => `what a typical post reached in ${days} days`, best: 'against a typical post on the same network', came: 'in this period, old posts included' },
  to: (a, b) => `${a} to ${b}`, on: (d) => `on ${d}`, from: (a, b) => `from ${a} to ${b}`, quarter: (q, y) => `${['1st', '2nd', '3rd', '4th'][q - 1]} quarter ${y}`,
  social: 'Social media', still: (d) => `until ${d}, still running`,
  posts: (n, s) => (n === 1 ? '1 post' : `${s} posts`), page: (a, b) => (b ? `Page ${a} of ${b}` : `Page ${a}`), continued: 'continued', nothing: 'Nothing is chosen for this report.',
  none: (when) => `Nothing was published ${when}.`, onNet: (posts, net) => `${posts} on ${net}.`, onNets: (posts, n) => `${posts} on ${n} networks.`,
  compared: (l) => `Compared with the time before, a typical post did ${l}.`, up: (l) => `better on ${l}`, down: (l) => `worse on ${l}`, same: (l) => `about the same on ${l}`, alone: { up: 'better', down: 'worse', same: 'about the same' }, byReactions: (n) => `${n} (reactions)`,
  first: 'There was nothing before, so there is nothing to compare with yet.', few: 'There are too few numbers to compare.',
  gap: 'Nothing was published in the time before, so there is nothing to compare with.', zero: 'A typical post had 0 in the time before, so there is no change in percent.', onlyOther: (posts, nets) => `${posts} on ${nets}. There are no numbers from there.`,
  cols: { posts: 'Posts', change: 'Change', date: 'Date', post: 'Post', views: 'Views', reactions: 'Reactions' }, before: 'before', metric: { views: 'views', reactions: 'reactions' },
  more: (n) => `${n}% more`, less: (n) => `${n}% less`, morePerDay: (n) => `${n}% more per day`, lessPerDay: (n) => `${n}% less per day`,
  xOff: 'not measured, because X charges for reading',
  state: {
    not_given: 'not given', no_post: 'no post', young: ({ from }) => `counts from ${from}`, not_read: 'not read', before_build: 'not known', no_data: 'no number', changed: 'counted differently', campaign_off: 'not read', gone: 'deleted there', off: 'not read',
    no_post_before: 'no post before', before_unknown: 'before: not known', few: 'too few to compare', same: 'about the same', zero_before: 'before: 0', now_part: ({ counted, posts }) => `only ${counted} of ${posts} known`,
    not_over: 'not over yet', starts: 'being counted from now on', part: ({ days }) => (days === 1 ? '1 day is missing' : `${days} days are missing`), nothing_before: 'nothing before', joined: ({ from }) => `new since ${from}`,
  },
  missing: { young: (n) => `${n} still too young`, not_read: (n) => `${n} not read`, no_data: (n) => `${n} no number`, before_build: (n) => `${n} not known`, changed: (n) => `${n} counted differently`, campaign_off: (n) => `${n} not read`, gone: (n) => `${n} deleted there` },
  why: { young: ({ from }) => `counts from ${from}`, not_given: 'not given', not_read: 'not read', no_data: 'no number', off: 'not read', before_build: 'not known', changed: 'counted differently', campaign_off: 'not read', gone: 'deleted there' },
  fol: { about: (n) => `about ${n}`, more: (n) => `${n} more`, fewer: (n) => `${n} fewer`, same: 'unchanged', one_day: 'one day so far', under_step: (n) => `change under ${n}`, since: (d) => `counted since ${d}`, unread: 'not read in this period', missing: (n) => (n === 1 ? '1 day not read' : `${n} days not read`), none: 'No followers were counted in this period.' },
  typical: 'typical', times: (x) => `${x} times typical`, deleted: 'deleted since', tooYoung: 'No post of this period has a number yet.', tooFew: 'Too few posts to name the best ones.', noTypical: 'A typical post has 0, so no post can be measured against it.',
  format: 'Format', hour: 'Hour', hours: (a, b) => `${a}:00 to ${b}:00`, noBest: 'No format and no hour stands out.', noCame: 'What came in is not known for this period.',
  formats: { image: 'Image', reel: 'Reel', carousel: 'Carousel', text: 'Text', video: 'Video', story: 'Story', poll: 'Poll', article: 'Article', 'youtube-short': 'YouTube Short', 'youtube-longform': 'YouTube video', 'nostr-longform': 'Article' },
  how: 'How this was counted',
  note: {
    after: ({ days }) => `Each post counts with the number it had ${days} days after it was published.`, typical: ({ posts }) => `Typical is the post in the middle: half did better, half did worse. A change in percent needs ${posts} posts on both sides.`,
    young: ({ n, posts, days }) => `${posts === 1 ? '1 post is' : `${n} posts are`} younger than ${days} days and not counted yet.`, reactions: ({ nets, one }) => `${nets} ${one ? 'gives' : 'give'} no views, so reactions are counted there.`,
    noData: ({ net, posts, n }) => `${net} was asked and has no number for ${posts === 1 ? '1 post' : `${n} posts`}.`, beforeBuild: ({ day }) => (day ? `Numbers of single posts are kept since ${day}. Earlier ones are mostly not known.` : 'For older posts the number is not known.'),
    notGiven: 'Where it says "not given", the network does not give this number for the post.', changed: 'A network now counts views differently. Numbers counted in the old way are not compared.', stopped: ({ net, day }) => `${net} was not read from ${day}. Those numbers are not known.`,
    followersSince: ({ day }) => `Followers are counted since ${day}. Earlier numbers do not exist.`, followersGap: 'On some days the followers were not read. The line has a break there.', otherAccount: ({ net, day }) => `On ${net} another account was connected until ${day}. The change counts from the new one.`,
    rounded: ({ net, step }) => `${net} rounds the number of followers down to steps of ${step}.`, noFollowers: ({ net }) => `${net} has no followers.`, xOff: 'X is not measured, because X charges for reading.',
    came: '"What came in" counts everything that was added in this period, for old posts too.', cameNot: ({ nets, one }) => `${nets} ${one ? 'does' : 'do'} not say what came in.`,
    other: ({ nets, posts, n }) => `Also published: ${posts === 1 ? '1 post' : `${n} posts`} on ${nets}. There are no numbers from there.`,
  },
  edit: { leave: (part) => `Leave out: ${part}`, words: 'Your words', hint: 'A few words to your client. Empty means nothing is printed here.' },
  print: { title: 'Print page', hint: 'In the print window choose "Save as PDF".', again: 'Open the print window' }, file: 'report',
};
const DE = {
  part: { words: 'Deine Worte', sum: 'In einem Satz', networks: 'Netzwerke', followers: 'Follower', best: 'Beste Beiträge', worked: 'Am besten lief', came: 'Was dazukam', posts: 'Alle Beiträge' },
  under: { networks: ({ days }) => `was ein typischer Beitrag in ${days} Tagen erreichte`, best: 'gegen einen typischen Beitrag auf demselben Netzwerk', came: 'in diesem Zeitraum, alte Beiträge eingerechnet' },
  to: (a, b) => `${a} bis ${b}`, on: (d) => `am ${d}`, from: (a, b) => `vom ${a} bis ${b}`, quarter: (q, y) => `${q}. Quartal ${y}`,
  social: 'Social Media', still: (d) => `bis ${d}, läuft noch`,
  posts: (n, s) => (n === 1 ? '1 Beitrag' : `${s} Beiträge`), page: (a, b) => (b ? `Seite ${a} von ${b}` : `Seite ${a}`), continued: 'Fortsetzung', nothing: 'Für diesen Bericht ist nichts ausgewählt.',
  none: (when) => `${when.replace(/^./, (x) => x.toUpperCase())} wurde nichts veröffentlicht.`, onNet: (posts, net) => `${posts} auf ${net}.`, onNets: (posts, n) => `${posts} auf ${n} Netzwerken.`,
  compared: (l) => `Ein typischer Beitrag lief im Vergleich zu vorher ${l}.`, up: (l) => `besser auf ${l}`, down: (l) => `schwächer auf ${l}`, same: (l) => `etwa gleich auf ${l}`, alone: { up: 'besser', down: 'schwächer', same: 'etwa gleich' }, byReactions: (n) => `${n} (Reaktionen)`,
  first: 'Vorher gab es nichts, darum gibt es noch keinen Vergleich.', few: 'Es sind zu wenige Zahlen für einen Vergleich.',
  gap: 'Im Zeitraum davor wurde nichts veröffentlicht, darum gibt es keinen Vergleich.', zero: 'Ein typischer Beitrag hatte vorher 0, darum gibt es keine Veränderung in Prozent.', onlyOther: (posts, nets) => `${posts} auf ${nets}. Von dort gibt es keine Zahlen.`,
  cols: { posts: 'Beiträge', change: 'Veränderung', date: 'Datum', post: 'Beitrag', views: 'Aufrufe', reactions: 'Reaktionen' }, before: 'vorher', metric: { views: 'Aufrufe', reactions: 'Reaktionen' },
  more: (n) => `${n} % mehr`, less: (n) => `${n} % weniger`, morePerDay: (n) => `${n} % mehr pro Tag`, lessPerDay: (n) => `${n} % weniger pro Tag`,
  xOff: 'nicht gemessen, weil X für das Lesen Geld verlangt',
  state: {
    not_given: 'nicht geliefert', no_post: 'kein Beitrag', young: ({ from }) => `zählt ab ${from}`, not_read: 'nicht gelesen', before_build: 'nicht bekannt', no_data: 'keine Zahl', changed: 'anders gezählt', campaign_off: 'nicht gelesen', gone: 'dort gelöscht', off: 'nicht gelesen',
    no_post_before: 'vorher kein Beitrag', before_unknown: 'vorher: nicht bekannt', few: 'zu wenige für den Vergleich', same: 'etwa gleich', zero_before: 'vorher: 0', now_part: ({ counted, posts }) => `nur ${counted} von ${posts} bekannt`,
    not_over: 'noch nicht vorbei', starts: 'wird ab jetzt gezählt', part: ({ days }) => (days === 1 ? '1 Tag fehlt' : `${days} Tage fehlen`), nothing_before: 'vorher nichts', joined: ({ from }) => `neu seit ${from}`,
  },
  missing: { young: (n) => `${n} noch zu jung`, not_read: (n) => `${n} nicht gelesen`, no_data: (n) => `${n} ohne Zahl`, before_build: (n) => `${n} nicht bekannt`, changed: (n) => `${n} anders gezählt`, campaign_off: (n) => `${n} nicht gelesen`, gone: (n) => `${n} dort gelöscht` },
  why: { young: ({ from }) => `zählt ab ${from}`, not_given: 'nicht geliefert', not_read: 'nicht gelesen', no_data: 'keine Zahl', off: 'nicht gelesen', before_build: 'nicht bekannt', changed: 'anders gezählt', campaign_off: 'nicht gelesen', gone: 'dort gelöscht' },
  fol: { about: (n) => `etwa ${n}`, more: (n) => `${n} mehr`, fewer: (n) => `${n} weniger`, same: 'unverändert', one_day: 'erst ein Tag', under_step: (n) => `Änderung unter ${n}`, since: (d) => `gezählt seit ${d}`, unread: 'in diesem Zeitraum nicht gelesen', missing: (n) => (n === 1 ? '1 Tag nicht gelesen' : `${n} Tage nicht gelesen`), none: 'In diesem Zeitraum wurden keine Follower gezählt.' },
  typical: 'typisch', times: (x) => `${x}-mal so viel wie typisch`, deleted: 'inzwischen gelöscht', tooYoung: 'Noch kein Beitrag dieses Zeitraums hat eine Zahl.', tooFew: 'Zu wenige Beiträge, um die besten zu nennen.', noTypical: 'Ein typischer Beitrag hat 0, daran lässt sich kein Beitrag messen.',
  format: 'Format', hour: 'Stunde', hours: (a, b) => `${a} bis ${b} Uhr`, noBest: 'Kein Format und keine Uhrzeit sticht heraus.', noCame: 'Was dazukam, ist für diesen Zeitraum nicht bekannt.',
  formats: { image: 'Bild', reel: 'Reel', carousel: 'Karussell', text: 'Text', video: 'Video', story: 'Story', poll: 'Umfrage', article: 'Artikel', 'youtube-short': 'YouTube Short', 'youtube-longform': 'YouTube-Video', 'nostr-longform': 'Artikel' },
  how: 'So wurde gezählt',
  note: {
    after: ({ days }) => `Jeder Beitrag zählt mit der Zahl, die er ${days} Tage nach der Veröffentlichung hatte.`, typical: ({ posts }) => `Typisch ist der Beitrag in der Mitte: Die Hälfte lief besser, die Hälfte schwächer. Eine Veränderung in Prozent braucht ${posts} Beiträge auf beiden Seiten.`,
    young: ({ n, posts, days }) => `${posts === 1 ? '1 Beitrag ist' : `${n} Beiträge sind`} jünger als ${days} Tage und noch nicht gezählt.`, reactions: ({ nets, one }) => `${nets} ${one ? 'liefert' : 'liefern'} keine Aufrufe, dort zählen die Reaktionen.`,
    noData: ({ net, posts, n }) => `${net} wurde gefragt und hat für ${posts === 1 ? '1 Beitrag' : `${n} Beiträge`} keine Zahl.`, beforeBuild: ({ day }) => (day ? `Die Zahlen einzelner Beiträge werden seit dem ${day} gespeichert. Frühere sind meist nicht bekannt.` : 'Bei älteren Beiträgen ist die Zahl nicht bekannt.'),
    notGiven: 'Wo «nicht geliefert» steht, gibt das Netzwerk diese Zahl für den Beitrag nicht heraus.', changed: 'Ein Netzwerk zählt Aufrufe inzwischen anders. Zahlen nach der alten Zählweise werden nicht verglichen.', stopped: ({ net, day }) => `${net} wurde ab dem ${day} nicht gelesen. Diese Zahlen sind nicht bekannt.`,
    followersSince: ({ day }) => `Follower werden seit dem ${day} gezählt. Frühere Zahlen gibt es nicht.`, followersGap: 'An einzelnen Tagen wurden die Follower nicht gelesen. Dort hat die Linie eine Lücke.', otherAccount: ({ net, day }) => `Auf ${net} war bis ${day} ein anderes Konto verbunden. Die Veränderung zählt ab dem neuen.`,
    rounded: ({ net, step }) => `${net} rundet die Zahl der Follower auf ${step}er-Schritte ab.`, noFollowers: ({ net }) => `${net} hat keine Follower.`, xOff: 'X wird nicht gemessen, weil X für das Lesen Geld verlangt.',
    came: '«Was dazukam» zählt alles, was in diesem Zeitraum neu war, auch bei alten Beiträgen.', cameNot: ({ nets, one }) => `${nets} ${one ? 'sagt' : 'sagen'} nicht, was dazukam.`,
    other: ({ nets, posts, n }) => `Ausserdem veröffentlicht: ${posts === 1 ? '1 Beitrag' : `${n} Beiträge`} auf ${nets}. Von dort gibt es keine Zahlen.`,
  },
  edit: { leave: (part) => `Weglassen: ${part}`, words: 'Deine Worte', hint: 'Ein paar Worte an deine Kundschaft. Bleibt das leer, wird hier nichts gedruckt.' },
  print: { title: 'Druckseite', hint: 'Wähle im Druckfenster «Als PDF sichern».', again: 'Druckfenster öffnen' }, file: 'bericht',
};
export const PACKS = Object.freeze({ en: EN, de: DE });

export function wordsFor(report, language = report.settings.language) {
  const { lang, tag } = formOf(language, report.locale, report.zone); const w = PACKS[lang];
  const noon = (d) => new Date(`${d}T12:00:00Z`);
  const fmt = (o) => { const f = new Intl.DateTimeFormat(tag, { timeZone: 'UTC', ...o }); return (d) => f.format(noon(d)); };
  const year = report.to.slice(0, 4); const short = fmt({ day: 'numeric', month: lang === 'de' ? 'numeric' : 'short' }); const long = fmt({ day: 'numeric', month: lang === 'de' ? 'numeric' : 'short', year: 'numeric' });
  // A German date ends with a full stop, so a sentence that ends with one needs no second.
  const tidy = (s) => s.replace(/(\d\.\d{1,2}\.)\./g, '$1');
  const day = (d) => (d.slice(0, 4) === year ? short(d) : long(d)); const span = (a, b) => (a === b ? day(a) : w.to(day(a), day(b)));
  const number = new Intl.NumberFormat(tag); const n = (v) => number.format(v);
  const month = fmt({ month: 'long', year: 'numeric' });
  const title = () => { const { name, from, to } = report; if (!name) return `${span(from, to)}${/\d{4}$/.test(day(to)) ? '' : lang === 'de' ? year : ` ${year}`}`; return name.includes('Q') ? w.quarter(+name.slice(-1), name.slice(0, 4)) : month(`${name}-01`); };
  const list = (l) => new Intl.ListFormat(lang === 'de' ? 'de' : 'en-GB', { type: 'conjunction' }).format(l);
  const say = (v, vars) => (typeof v === 'function' ? v(vars) : v ?? '');
  const dated = (o) => (o?.from ? { ...o, from: day(o.from) } : o);
  return {
    ...w, lang, tag, tidy, day, span, n, title: title(), list, month,
    during: (a, b) => (a === b ? w.on(day(a)) : w.from(day(a), day(b))),
    ratio: (r) => (r >= 0.95 && r < 1.05 ? w.typical : w.times(new Intl.NumberFormat(tag, { maximumFractionDigits: r >= 9.5 ? 0 : 1 }).format(r))),
    stateOf: (o) => (o.state === 'same' ? w.state.same : say(w.state[o.state], dated(o))), whyOf: (o) => say(w.why[o.why], dated(o)),
    missingOf: (o) => Object.entries(o.missing || {}).filter(([k]) => w.missing[k]).map(([k, c]) => w.missing[k](n(c))),
    noteOf: ({ what, ...v }) => tidy(say(w.note[what], { ...v, ...(v.day ? { day: day(v.day) } : {}), ...(v.posts !== undefined ? { n: n(v.posts) } : {}), ...(v.network ? { net: nameOf(v.network) } : {}), ...(v.networks ? { nets: list(v.networks.map(nameOf)), one: v.networks.length === 1 } : {}) })),
    fileName: (project) => `${project}_${w.file}_${report.key}`,
  };
}

// The language an agent or a page may ask for instead of the project's own.
export const wrongLanguage = (l) => (l === null || l === undefined || ['en', 'de'].includes(l) ? null : errorBody('invalid_input', 'language must be en or de'));
