// Aktualizuje data/restaurants.json — restaurace v okolí Zlonic, jejich
// polední (týdenní) menu a stálé jídelní lístky. Spouští ho droplet cron
// (infra/do-pipelines/crontab.example), appka sama žádné volání na weby
// restaurací nedělá, jen čte výsledný JSON.
//
// Které podniky a proč právě tyhle zdroje: ověřeno sondou přímo na webech
// (listopad 2026), viz data/README.md, sekce Restaurace. Shrnutí:
//   - Kralovický dvůr: denní menu = HTML tabulky po dnech s datem, stálý
//     lístek = HTML. Odkaz na týdenní menu se mění každý týden
//     (/5-denni-menu-30-11-4-12-2026), hledáme ho na hlavní stránce.
//   - Hugo (Slaný): týdenní menu je na hlavní stránce v bloku
//     .hugo--daily-menu (den v týdnu + číslo dne, BEZ měsíce). Na stránce
//     jsou navíc skryté staré Elementor bloky ("Čtvrtek 18") — ty nečteme.
//   - Továrna (Slaný): týdenní menu je PDF s textovou vrstvou (export z
//     PowerPointu), název souboru se mění, hledáme odkaz "Týdenní menu".
//     Stálý lístek je PDF bez textu (křivky) → jen odkaz.
//   - Golf Beřovice / Staré Slaný: menu jsou obrázky → jen odkaz.
//   - Zlonická jídelna, Dělnický dům: jen Facebook → jen odkaz.
//   - Kitakata: menu jen na fotkách v Google Maps → jen odkaz.
//
// Zásady (stejné jako u ostatních pipeline v repu):
//   1. Nikdy nevymýšlet. Co se nepodaří přečíst, appka ukáže jako odkaz
//      "menu u restaurace", ne jako prázdné nebo staré menu.
//   2. Žádné staré menu jako aktuální: dny mimo okno [dnes − 6, dnes + 13]
//      zahazujeme, a když web restaurace pořád ukazuje menu z minulého
//      týdne, appka ho prostě nemá.
//   3. Chyba jedné restaurace neshodí ostatní. Když čtení selže, ponecháme
//      poslední úspěšně přečtené menu té restaurace, pokud pořád obsahuje
//      dny z aktuálního okna (jinak nic).

import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT_PATH = 'data/restaurants.json';
const FETCH_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;
const UA = 'Mozilla/5.0 (compatible; vezlonicich.cz menu bot; +https://vezlonicich.cz)';

// Pevný seznam podniků (vybraný s uživatelem). `daily`/`permanent` říká,
// odkud (a jestli vůbec) menu čteme; `links` jsou odkazy, které appka
// ukáže vždy — i když se čtení povede, ať si to člověk může ověřit u zdroje.
export const RESTAURANTS = [
  {
    id: 'kralovicky-dvur', name: 'Kralovický dvůr', place: 'Královice (Zlonice)',
    address: 'Královice 91, Zlonice', phone: '+420 606 716 020',
    links: [
      { kind: 'web', url: 'https://www.kralovickydvur.cz/' },
      { kind: 'menu', url: 'https://kralovickydvur.cz/7-jidelni-listek' },
    ],
    daily: 'kralovicky', permanent: 'kralovicky',
  },
  {
    id: 'hugo', name: 'Hugo Restaurant', place: 'Slaný',
    address: 'Wilsonova 585, Slaný', phone: '+420 734 154 250',
    links: [
      { kind: 'web', url: 'https://www.bagelcafe.cz/' },
      { kind: 'menu', url: 'https://www.bagelcafe.cz/stale-menu/' },
    ],
    daily: 'hugo', permanent: 'hugo',
  },
  {
    id: 'tovarna', name: 'Továrna Pivovar', place: 'Slaný',
    address: 'Wilsonova 689, Slaný', phone: '+420 312 522 822',
    links: [
      { kind: 'web', url: 'https://www.tovarnapivovar.cz/restaurace/' },
    ],
    daily: 'tovarna', permanent: null,
  },
  {
    id: 'stare-slany', name: 'Staré Slaný (Golf Beřovice)', place: 'Beřovice',
    address: 'Beřovice 15', phone: '+420 734 134 935',
    links: [
      { kind: 'web', url: 'https://www.gcbr.cz/restaurace/' },
      { kind: 'daily-image', url: 'https://www.gcbr.cz/restaurace/poledni-menu/' },
      { kind: 'menu-image', url: 'https://www.gcbr.cz/restaurace/stale-menu/' },
    ],
    daily: null, permanent: null,
  },
  {
    id: 'zlonicka-jidelna', name: 'Zlonická jídelna', place: 'Zlonice',
    address: 'nám. Pod Lipami 5, Zlonice', phone: null,
    links: [{ kind: 'facebook', url: 'https://www.facebook.com/Zlonickajidelna/' }],
    daily: null, permanent: null,
  },
  {
    id: 'delnicky-dum', name: 'Dělnický dům', place: 'Zlonice',
    address: 'Revoluční 237, Zlonice', phone: null,
    links: [{ kind: 'facebook', url: 'https://www.facebook.com/p/D%C4%9Bl%C5%88%C3%A1k-Zlonice-100054344449471/' }],
    daily: null, permanent: null,
  },
  {
    id: 'kitakata', name: 'Kitakata', place: 'Slaný',
    address: 'Ouvalova 390, Slaný', phone: null,
    links: [{ kind: 'maps', url: 'https://maps.app.goo.gl/gyu6eALUtjzGRDKQ6' }],
    daily: null, permanent: null,
  },
];

// ---------- obecné pomůcky ----------

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', hellip: '…',
  bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', sbquo: '‚', deg: '°', middot: '·', times: '×', euro: '€',
  aacute: 'á', Aacute: 'Á', eacute: 'é', Eacute: 'É', iacute: 'í', Iacute: 'Í', oacute: 'ó', Oacute: 'Ó',
  uacute: 'ú', Uacute: 'Ú', yacute: 'ý', Yacute: 'Ý', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü',
  scaron: 'š', Scaron: 'Š', ccaron: 'č', Ccaron: 'Č', rcaron: 'ř', Rcaron: 'Ř', zcaron: 'ž', Zcaron: 'Ž',
  ecaron: 'ě', Ecaron: 'Ě', ncaron: 'ň', Ncaron: 'Ň', tcaron: 'ť', Tcaron: 'Ť', dcaron: 'ď', Dcaron: 'Ď',
  uring: 'ů', Uring: 'Ů', ntilde: 'ñ', Ntilde: 'Ñ', egrave: 'è', agrave: 'à', ecirc: 'ê', acirc: 'â', ccedil: 'ç',
};

export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-zA-Z]+);/g, (m, n) => NAMED_ENTITIES[n] ?? m);
}

const clean = (s) => decodeEntities(s).replace(/[\s ]+/g, ' ').trim();

// HTML → řádky čistého textu (stejně jako sonda, kterou jsme ověřovali).
export function htmlToLines(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, '\n')
    .split('\n').map(clean).filter(Boolean);
}

const isCaps = (s) => /\p{Lu}/u.test(s) && s === s.toLocaleUpperCase('cs');

// Polévka vs. hlavní jídlo — appka podle toho umí polévky skrýt/řadit
// zvlášť. Klíčová slova + objem v litrech (Továrna píše "0,2l").
const SOUP_RE = /pol[ée]vk|v[ýy]var|kr[ée]m\b|kulajd|bor[šs][čc]|kaldoun|frankfurtsk|dr[šs][ťt]kov|zeln[áa] pol|česnek[oa]?čk|cibulačk|bramboračk/i;
export function classify(name, { volume = false } = {}) {
  return volume || SOUP_RE.test(name) ? 'soup' : 'main';
}

// Kalendářní datum v Praze jako "YYYY-MM-DD" (droplet běží v UTC).
export function pragueDate(d = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(d);
}
const addDays = (iso, n) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

// Okno platných dnů — viz zásada 2 nahoře.
export function withinWindow(dateIso, today) {
  return dateIso >= addDays(today, -6) && dateIso <= addDays(today, 13);
}

const WEEKDAYS = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const weekdayIndex = (name) => WEEKDAYS.indexOf(name.trim().toLocaleLowerCase('cs'));

// Hugo píše jen "Pondělí 30" — měsíc dopočítáme: hledáme datum v okolí
// dneška, které sedí na číslo dne I den v týdnu (jinak nic, nehádáme).
export function resolveDayNumber(weekdayName, dayNum, today) {
  const wd = weekdayIndex(weekdayName);
  if (wd < 0) return null;
  for (let off = -7; off <= 14; off++) {
    const cand = addDays(today, off);
    const dt = new Date(cand + 'T12:00:00Z');
    if (dt.getUTCDate() === dayNum && dt.getUTCDay() === wd) return cand;
  }
  return null;
}

async function fetchWithRetry(url, { binary = false } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: controller.signal, redirect: 'follow' });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
      return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  throw lastErr;
}

// ---------- Kralovický dvůr ----------

const KD_BASE = 'https://www.kralovickydvur.cz';

export function findKralovickyDailyHref(homeHtml) {
  return homeHtml.match(/href="(\/\d+-denni-menu-[^"]+)"/)?.[1] ?? null;
}

// Každý den = jedna <table>: hlavička (th nebo první řádek s tučným
// textem) "Pondělí 30. 11. 2026", pak řádky [jídlo | "52,-"].
export function parseKralovickyDaily(html) {
  const days = [];
  for (const table of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
    let date = null;
    const items = [];
    for (const row of table.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const cells = [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => clean(m[1].replace(/<[^>]+>/g, ' ')));
      const joined = cells.join(' ');
      const dm = joined.match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/);
      if (dm && cells.filter(Boolean).length <= 1) {
        date = iso(dm[3], dm[2], dm[1]);
        continue;
      }
      if (cells.length >= 2) {
        const price = cells[cells.length - 1].match(/^(\d+)\s*,-/);
        const name = cells.slice(0, -1).join(' ').trim();
        if (price && name) items.push({ name, price: Number(price[1]), kind: classify(name) });
      }
    }
    if (date && items.length) days.push({ date, items });
  }
  return days;
}

// Stálý lístek: řádky "SEKCE" / "Název" / "popis" / "1,3,7" (alergeny) /
// "149,-". Sekce jsou VELKÝMI písmeny, názvy jídel normálně.
export function parseKralovickyPermanent(html) {
  const lines = htmlToLines(html);
  const start = lines.findIndex((l) => /^JÍDELNÍ LÍSTEK$/i.test(l) && isCaps(l));
  const endIdx = lines.findIndex((l, i) => i > start && /^(Fotogalerie|Jsme tu pro Vás)/.test(l));
  if (start < 0) return [];
  return groupPriced(lines.slice(start + 1, endIdx > 0 ? endIdx : undefined), {
    priceRe: /^(\d+)\s*,-$/,
    pick: (group) => {
      let section = null;
      while (group.length > 1 && isCaps(group[0])) section = group.shift();
      return { section, name: group[0], desc: group.slice(1).join(' ') || null };
    },
  });
}

// ---------- Hugo ----------

const HUGO_HOME = 'https://www.bagelcafe.cz/';
const HUGO_PERMANENT = 'https://www.bagelcafe.cz/stale-menu/';

export function parseHugoDaily(html, today) {
  const start = html.indexOf('hugo--daily-menu');
  if (start < 0) return [];
  const end = html.indexOf('menu-button', start);
  const block = html.slice(start, end > 0 ? end : start + 60000);
  const days = [];
  for (const part of block.split(/<div class="day\b/).slice(1)) {
    const up = part.match(/class="up">([\s\S]*?)<\/div>/)?.[1];
    const down = part.match(/class="down">\s*(\d{1,2})\s*<\/div>/)?.[1];
    if (!up || !down) continue;
    const date = resolveDayNumber(clean(up), Number(down), today);
    if (!date) continue;
    const items = [];
    for (const m of part.matchAll(/class="meal-name">([\s\S]*?)<\/span>/g)) {
      const text = clean(m[1].replace(/<[^>]+>/g, ' '));
      const pm = text.match(/^(.*?)\s*\((\d+)\s*Kč\)\s*$/);
      if (pm) items.push({ name: pm[1], price: Number(pm[2]), kind: classify(pm[1]) });
    }
    if (items.length) days.push({ date, items });
  }
  return days;
}

// Stálé menu: "SEKCE" / "NÁZEV" (velkými) / "popis" / "200g" / "289 Kč".
export function parseHugoPermanent(html) {
  const lines = htmlToLines(html);
  const start = lines.findIndex((l) => /^Milí hosté/.test(l));
  const end = lines.findIndex((l, i) => i > start && /^Provozovatel/.test(l));
  if (start < 0) return [];
  return groupPriced(lines.slice(start + 1, end > 0 ? end : undefined), {
    priceRe: /^(\d+)\s*Kč$/,
    pick: (group) => {
      const capsIdx = group.map((l, i) => (isCaps(l) ? i : -1)).filter((i) => i >= 0);
      if (!capsIdx.length) return { section: null, name: group[0], desc: group.slice(1).join(' ') || null };
      const nameIdx = capsIdx[capsIdx.length - 1];
      const prevCaps = capsIdx.length > 1 ? group[capsIdx[capsIdx.length - 2]] : null;
      return { section: prevCaps, name: group[nameIdx], desc: group.slice(nameIdx + 1).join(' ') || null };
    },
  });
}

// Společné: projde řádky, při každé ceně uzavře skupinu řádků od minulé
// ceny a nechá `pick` rozhodnout, co je sekce/název/popis. Alergeny
// ("1,3,7") a gramáž ("200g") zahazujeme. Sekce se "dědí" na další jídla.
function groupPriced(lines, { priceRe, pick }) {
  const out = [];
  let group = [];
  let section = null;
  for (const line of lines) {
    const pm = line.match(priceRe);
    if (pm) {
      if (group.length) {
        const r = pick(group);
        if (r.section) section = prettySection(r.section);
        if (r.name && r.name.length <= 140) {
          // Hugo píše názvy VELKÝMI písmeny — na webu by křičely, převedeme
          // na běžný zápis ("STEAK SVÍČKOVÁ" → "Steak svíčková").
          const name = isCaps(r.name) ? prettySection(r.name) : r.name;
          out.push({ section, name, desc: r.desc, price: Number(pm[1]), kind: classify(name) });
        }
      }
      group = [];
      continue;
    }
    if (/^[\d,\s]+$/.test(line) || /^\d+\s*g$/i.test(line) || /^REZERVACE$/.test(line)) continue;
    group.push(line);
  }
  return out;
}

const prettySection = (s) => (s.charAt(0) + s.slice(1).toLocaleLowerCase('cs')).replace(/\s*:\s*$/, '');

// ---------- Továrna ----------

const TOVARNA_PAGE = 'https://www.tovarnapivovar.cz/restaurace/';

export function findTovarnaWeeklyPdf(html) {
  for (const m of html.matchAll(/<a[^>]+href="([^"]+\.pdf)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    if (/týdenní menu/i.test(clean(m[2].replace(/<[^>]+>/g, ' ')))) return m[1];
  }
  return null;
}

// Text z `pdftotext -layout`. Továrna šablonu menu mění (ověřeno: koncem
// listopadu a začátkem prosince 2026 dva různé tvary), čtečka zvládá oba:
//   starý: "Pondělí 30.11.2026" / "Název /1,3,7/      120g / 169,-"
//          (+ případný pokračovací řádek názvu)
//   nový:  "PONDĚLÍ 07. 12." (bez roku) / "350 g   Název A 3,4,10   169 Kč"
// Když přijde třetí tvar, nic se nerozbije — vrátí prázdno a appka ukáže
// jen odkaz na PDF (a log droplu řekne, že čtečku je třeba upravit).
const DAY_HEAD_RE = /^(pondělí|úterý|středa|čtvrtek|pátek|sobota|neděle)\s+(\d{1,2})\.\s*(\d{1,2})\.(?:\s*(\d{4}))?/i;

// Rok chybí → vezmeme ten, se kterým datum padne do okna kolem dneška.
function withYear(d, m, y, today) {
  if (y) return iso(y, m, d);
  const ty = Number(today.slice(0, 4));
  for (const yy of [ty, ty + 1, ty - 1]) {
    const c = iso(yy, m, d);
    if (withinWindow(c, today)) return c;
  }
  return iso(ty, m, d);
}

export function parseTovarnaText(text, today = pragueDate()) {
  const days = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    const dm = line.trim().match(DAY_HEAD_RE);
    if (dm) {
      cur = { date: withYear(dm[2], dm[3], dm[4], today), items: [] };
      days.push(cur);
      continue;
    }
    if (!cur) continue;
    const newFmt = line.match(/^\s*(\d+(?:,\d+)?\s*(g|l|ml|ks))\s{2,}(.*?)\s{2,}(\d+)\s*Kč\s*$/i);
    const oldFmt = line.match(/^(.*?)\s+(\d+(?:,\d+)?\s*(g|l|ml|ks))\s*\/\s*(\d+)\s*,-\s*$/i);
    if (newFmt) {
      cur.items.push({ name: newFmt[3], portion: newFmt[1].replace(/\s+/g, ''), price: Number(newFmt[4]), volume: /l$/i.test(newFmt[2]), open: false });
    } else if (oldFmt) {
      cur.items.push({ name: oldFmt[1].trim(), portion: oldFmt[2].replace(/\s+/g, ''), price: Number(oldFmt[4]), volume: /l$/i.test(oldFmt[3]), open: true });
    } else if (cur.items.length && cur.items[cur.items.length - 1].open && !/^\s{20,}/.test(raw)) {
      // pokračování názvu (jen starý tvar, kde se dlouhé názvy zalamují)
      cur.items[cur.items.length - 1].name += ' ' + line.trim();
    }
  }
  for (const d of days) {
    d.items = d.items.map(({ volume, open, ...it }) => {
      const name = it.name
        .replace(/\s*\/[\d,\s]+\/\s*/g, ' ') // "/1,3,7/"
        .replace(/\s+A\s+[\d,\s]+$/, '') // "A 1,3,7"
        .replace(/\s+/g, ' ').trim();
      return { ...it, name, kind: classify(name, { volume }) };
    });
  }
  return days.filter((d) => d.items.length);
}

function pdfToText(buf) {
  const dir = mkdtempSync(join(tmpdir(), 'menu-'));
  try {
    const p = join(dir, 'menu.pdf');
    writeFileSync(p, buf);
    return execFileSync('pdftotext', ['-layout', p, '-'], { encoding: 'utf-8', timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- čtečky po restauracích ----------

const DAILY = {
  async kralovicky(today) {
    const home = await fetchWithRetry(KD_BASE + '/');
    const href = findKralovickyDailyHref(home);
    if (!href) throw new Error('Na hlavní stránce není odkaz na denní menu');
    const url = KD_BASE + href;
    return { url, days: parseKralovickyDaily(await fetchWithRetry(url)) };
  },
  async hugo(today) {
    return { url: HUGO_HOME, days: parseHugoDaily(await fetchWithRetry(HUGO_HOME), today) };
  },
  async tovarna(today) {
    const href = findTovarnaWeeklyPdf(await fetchWithRetry(TOVARNA_PAGE));
    if (!href) throw new Error('Na stránce restaurace není odkaz "Týdenní menu"');
    const url = new URL(href, TOVARNA_PAGE).href;
    return { url, days: parseTovarnaText(pdfToText(await fetchWithRetry(url, { binary: true })), today) };
  },
};

const PERMANENT = {
  async kralovicky() {
    const url = 'https://kralovickydvur.cz/7-jidelni-listek';
    return { url, items: parseKralovickyPermanent(await fetchWithRetry(url)) };
  },
  async hugo() {
    return { url: HUGO_PERMANENT, items: parseHugoPermanent(await fetchWithRetry(HUGO_PERMANENT)) };
  },
};

function readPrevious() {
  try {
    if (!existsSync(OUT_PATH)) return null;
    return JSON.parse(readFileSync(OUT_PATH, 'utf-8'));
  } catch {
    return null;
  }
}

export async function buildRestaurant(r, { today, nowIso, prev }) {
  const out = {
    id: r.id, name: r.name, place: r.place, address: r.address, phone: r.phone, links: r.links,
    daily: null, permanent: null,
  };
  const prevR = prev?.restaurants?.find((x) => x.id === r.id);

  if (r.daily) {
    try {
      const { url, days } = await DAILY[r.daily](today);
      const fresh = days.filter((d) => withinWindow(d.date, today));
      out.daily = fresh.length
        ? { status: 'ok', checked: nowIso, url, days: fresh }
        : { status: 'none', checked: nowIso, url, days: [], note: days.length ? 'Web ukazuje jen menu mimo aktuální týden.' : 'Menu na webu nenalezeno.' };
    } catch (err) {
      const keep = prevR?.daily?.days?.filter((d) => withinWindow(d.date, today)) || [];
      out.daily = { status: 'error', checked: nowIso, url: prevR?.daily?.url || null, days: keep, error: String(err.message || err) };
    }
  }

  if (r.permanent) {
    try {
      const { url, items } = await PERMANENT[r.permanent]();
      if (!items.length) throw new Error('Stálý lístek se nepodařilo přečíst (0 položek)');
      out.permanent = { status: 'ok', checked: nowIso, url, items };
    } catch (err) {
      // Stálý lístek se mění zřídka — poslední přečtený je lepší než nic,
      // appka ho ale označí datem, kdy byl naposledy ověřen.
      out.permanent = prevR?.permanent?.items?.length
        ? { ...prevR.permanent, status: 'stale', error: String(err.message || err) }
        : { status: 'error', checked: nowIso, items: [], error: String(err.message || err) };
    }
  }
  return out;
}

async function main() {
  const now = new Date();
  const today = pragueDate(now);
  const prev = readPrevious();
  const restaurants = [];
  for (const r of RESTAURANTS) restaurants.push(await buildRestaurant(r, { today, nowIso: now.toISOString(), prev }));
  const output = { status: 'ok', updated: now.toISOString(), today, restaurants };
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 1) + '\n');
  for (const r of restaurants) {
    const d = r.daily ? `${r.daily.status} ${r.daily.days.reduce((n, x) => n + x.items.length, 0)} jídel/${r.daily.days.length} dnů${r.daily.error ? ' — ' + r.daily.error : ''}` : 'jen odkaz';
    const p = r.permanent ? `${r.permanent.status} ${r.permanent.items.length} položek${r.permanent.error ? ' — ' + r.permanent.error : ''}` : 'jen odkaz';
    console.log(`${r.name}: denní ${d}; stálý ${p}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    console.error('Aktualizace restaurací selhala:', err);
    // Nepřepisujeme poslední dobrá data chybou (stejně jako winter-roads).
    if (readPrevious()?.status === 'ok') return;
    writeFileSync(OUT_PATH, JSON.stringify({ status: 'error', updated: new Date().toISOString(), message: String(err.message || err) }, null, 2) + '\n');
  });
}
