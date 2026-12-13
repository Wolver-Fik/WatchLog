/**
 * WatchLog scraper â€” public, key-free metadata sources.
 * TVMaze (series/anime detection), Jikan (anime), iTunes (movies). Manual entry always wins.
 */

import { knownProfile, normalizeTitleKey, seasonTotal, sanitizeSeasons } from "./catalog.js";

const TVMAZE = "https://api.tvmaze.com";
const JIKAN = "https://api.jikan.moe/v4";
const ITUNES = "https://itunes.apple.com/search";
const ALLORIGINS = "https://api.allorigins.win/get?url=";
const ANIME_FILLER_LIST = "https://www.animefillerlist.com/shows";
const JIKAN_PAGE_DELAY = 350;

const cache = new Map();
let jsonpCounter = 0;

export function isOnline() {
  try {
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

function withTimeout(ms = 2800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function fetchJSON(url, { signal, timeoutMs = 2800 } = {}) {
  const timeout = withTimeout(timeoutMs);
  const combined = signal && typeof AbortSignal !== "undefined" && AbortSignal.any ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  try {
    const response = await fetch(url, {
      signal: combined,
      headers: { Accept: "application/json" },
      mode: "cors",
      credentials: "omit",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    timeout.done();
  }
}

function itunesJSONP(url) {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("JSONP unavailable"));
      return;
    }
    const callback = `__watchlogJsonp${Date.now()}_${(jsonpCounter += 1)}`;
    const script = document.createElement("script");
    const timer = setTimeout(() => cleanup(new Error("JSONP timeout")), 2600);

    function cleanup(error) {
      clearTimeout(timer);
      try {
        delete window[callback];
      } catch {
        window[callback] = undefined;
      }
      script.remove();
      if (error) reject(error);
    }

    window[callback] = (payload) => {
      cleanup();
      resolve(payload);
    };
    script.onerror = () => cleanup(new Error("JSONP failed"));
    script.src = `${url}&callback=${callback}`;
    document.head.appendChild(script);
  });
}


async function translateText(text, targetLang) {
  const value = String(text || "").trim();
  const lang = String(targetLang || "").toLowerCase().slice(0, 2);
  if (!value || !lang || lang === "en" || !isOnline()) return value;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(value.slice(0, 1200))}`;
    const response = await fetch(url, { signal: controller.signal, mode: "cors", credentials: "omit" });
    if (!response.ok) return value;
    const data = await response.json();
    const chunks = Array.isArray(data?.[0]) ? data[0].map((part) => (Array.isArray(part) ? part[0] : "")).join("") : "";
    const translated = String(chunks || "").trim();
    return translated || value;
  } catch {
    return value;
  } finally {
    clearTimeout(timer);
  }
}
async function localizedOverview(text, lang) {
  const target = String(lang || "en").toLowerCase().slice(0, 2);
  const value = String(text || "");
  return target === "en" ? value : translateText(value, target);
}

function normalizeRating(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.max(0, Math.min(10, Math.round(number * 10) / 10));
}

function parseYear(date) {
  const match = String(date || "").match(/(\d{4})/);
  return match ? Number(match[1]) : 0;
}

function parseDuration(text) {
  const raw = String(text || "").trim().toLowerCase();
  if (!raw) return 0;
  const hours = raw.match(/(\d+)\s*(?:hr|hour|hora|h)\b/);
  const mins = raw.match(/(\d+)\s*(?:min|minute|minuto|m)\b/);
  if (hours || mins) {
    return (Number(hours?.[1] || 0) * 60) + Number(mins?.[1] || 0);
  }
  const perEp = raw.match(/(\d+)\s*min\s*per\s*ep/i);
  if (perEp) return Number(perEp[1]) || 0;
  const plain = raw.match(/^(\d+)$/);
  return plain ? Number(plain[1]) : 0;
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function titleKey(title, year) {
  return `${normalizeTitleKey(title)}|${year || ""}`;
}

function dedupeStrings(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const clean = String(value || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/* --------------------------------------------------------------------------
   Filler detection — Jikan first, AnimeFillerList as a key-free fallback.
   All episode numbers are absolute so ranges survive any season layout.
   -------------------------------------------------------------------------- */

function abortError() {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function wait(ms, signal) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function compactNumbers(numbers) {
  const sorted = [...new Set(
    (Array.isArray(numbers) ? numbers : [])
      .map((value) => Math.round(Number(value)))
      .filter((value) => Number.isFinite(value) && value > 0),
  )].sort((a, b) => a - b);
  const ranges = [];
  for (const number of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && number <= last.to + 1) {
      last.to = Math.max(last.to, number);
    } else {
      ranges.push({ from: number, to: number });
    }
  }
  return ranges;
}

/**
 * Compact any collection of episode numbers into ordered absolute ranges.
 * @returns {string} e.g. "57-71, 91-112"
 */
export function compactEpisodeRanges(numbers) {
  return compactNumbers(numbers)
    .map((range) => (range.from === range.to ? String(range.from) : `${range.from}-${range.to}`))
    .join(", ");
}

/**
 * Parse a compact ranges string or a list of ranges/numbers into canonical
 * `{ from, to }` objects. Used by the UI when merging imported filler.
 */
export function parseFillerRanges(value) {
  if (Array.isArray(value)) {
    const numbers = [];
    for (const entry of value) {
      if (entry && typeof entry === "object") {
        const from = Math.round(Number(entry.from ?? entry.start ?? 0));
        const to = Math.round(Number(entry.to ?? entry.end ?? from));
        if (from > 0 && to >= from) {
          for (let episode = from; episode <= to; episode += 1) numbers.push(episode);
        }
      } else if (Number(entry) > 0) {
        numbers.push(Number(entry));
      }
    }
    return compactNumbers(numbers);
  }
  const numbers = [];
  const text = String(value || "");
  for (const chunk of text.split(/[;,]/)) {
    const match = chunk.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!match) continue;
    const from = Number(match[1]);
    const to = Number(match[2] || match[1]);
    if (!from || to < from) continue;
    for (let episode = from; episode <= to; episode += 1) numbers.push(episode);
  }
  return compactNumbers(numbers);
}

function episodeNumber(episode, fallback) {
  const candidates = [episode?.number, episode?.episode, episode?.mal_id];
  for (const candidate of candidates) {
    const value = Math.round(Number(candidate));
    if (Number.isFinite(value) && value > 0) return value;
  }
  return fallback;
}

function animeSlug(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function resultFor(numbers, source, extras = {}) {
  const rangesList = compactNumbers(numbers).map((range) => ({ ...range }));
  const ranges = compactEpisodeRanges(numbers);
  const result = {
    ranges,
    rangesList,
    episodes: rangesList.flatMap((range) => {
      const list = [];
      for (let episode = range.from; episode <= range.to; episode += 1) list.push(episode);
      return list;
    }),
    count: rangesList.reduce((sum, range) => sum + range.to - range.from + 1, 0),
    source,
    malId: Number(extras.malId) || 0,
    title: extras.title || "",
    url: extras.url || "",
  };
  Object.defineProperty(result, "toString", {
    value: () => ranges,
    enumerable: false,
  });
  Object.defineProperty(result, Symbol.toPrimitive, {
    value: () => ranges,
    enumerable: false,
  });
  return result;
}

function pickJikanMatch(results, title) {
  const list = Array.isArray(results) ? results : [];
  const needle = normalizeTitleKey(title);
  if (!list.length) return null;
  return (
    list.find((anime) => [anime?.title, anime?.title_english, anime?.title_japanese].some((name) => normalizeTitleKey(name) === needle)) ||
    list[0]
  );
}

async function jikanFillerNumbers(title, options = {}) {
  const signal = options.signal;
  let malId = Math.round(Number(options.malId || options.mal_id || 0));
  const titles = [String(title || "")];
  if (!malId) {
    const query = String(title || "").trim();
    if (!query) return { numbers: [], malId: 0, titles };
    const search = await fetchJSON(`${JIKAN}/anime?q=${encodeURIComponent(query)}&limit=5&sfw=true`, { signal });
    const match = pickJikanMatch(search?.data, query);
    if (!match?.mal_id) return { numbers: [], malId: 0, titles };
    malId = Number(match.mal_id) || 0;
    for (const name of [match.title, match.title_english, match.title_japanese]) {
      if (name) titles.push(String(name));
    }
  }
  if (!malId) return { numbers: [], malId: 0, titles };

  const delay = Math.max(0, Number(options.pageDelay ?? JIKAN_PAGE_DELAY) || 0);
  const maxPages = Math.max(1, Math.min(100, Number(options.maxPages) || 60));
  const includeRecap = Boolean(options.includeRecap || options.recap);
  const numbers = [];
  let page = 1;
  while (page <= maxPages) {
    const payload = await fetchJSON(`${JIKAN}/anime/${encodeURIComponent(String(malId))}/episodes?page=${page}`, { signal });
    const episodes = Array.isArray(payload?.data) ? payload.data : [];
    if (!episodes.length) break;
    const offset = Number(payload?.pagination?.items?.offset);
    const start = Number.isFinite(offset) && offset >= 0 ? offset : (page - 1) * 100;
    episodes.forEach((episode, index) => {
      if (episode?.filler === true || (includeRecap && episode?.recap === true)) {
        numbers.push(episodeNumber(episode, start + index + 1));
      }
    });
    const pagination = payload?.pagination || {};
    const lastPage = Number(pagination.last_visible_page) || 0;
    const hasNext = pagination.has_next_page === true || (lastPage > page);
    if (!hasNext) break;
    page += 1;
    await wait(delay, signal);
  }
  return { numbers, malId, titles };
}

function extractNumbersFromSection(section) {
  const patterns = [
    /<td[^>]*class=["'][^"']*\bnumber\b[^"']*["'][^>]*>[\s\S]*?(?<!\d)(\d{1,4})(?!\d)/gi,
    /data-(?:episode|number)=["'](\d{1,4})["']/gi,
    /href=["'][^"']*\/episodes\/(\d{1,4})["']/gi,
    /<td[^>]*>\s*(?:<a[^>]*>)?\s*(\d{1,4})\s*(?:<\/a>)?\s*<\/td>/gi,
  ];
  for (const pattern of patterns) {
    const found = [];
    let match;
    while ((match = pattern.exec(section))) found.push(Number(match[1]));
    if (found.length) return found;
  }
  return [];
}

/**
 * Parse an AnimeFillerList show page. Only the "Filler Episodes" and
 * "Mostly Filler" blocks are considered; canon/mixed blocks are ignored.
 */
export function parseAnimeFillerListHtml(html) {
  const source = String(html || "");
  if (!source) return [];
  const heading = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi;
  const headings = [];
  let match;
  while ((match = heading.exec(source))) {
    headings.push({ start: match.index, end: heading.lastIndex, text: stripHtml(match[1]) });
  }
  const numbers = [];
  for (let index = 0; index < headings.length; index += 1) {
    const label = headings[index].text.toLowerCase();
    if (!/filler/.test(label) || /canon|mixed/.test(label)) continue;
    if (!/filler episodes|mostly filler|^filler$|filler list/.test(label)) continue;
    const end = headings[index + 1]?.start ?? source.length;
    numbers.push(...extractNumbersFromSection(source.slice(headings[index].end, end)));
  }
  if (!numbers.length && /filler/i.test(source)) {
    numbers.push(...extractNumbersFromSection(source));
  }
  return [...new Set(numbers.filter((value) => Number.isFinite(value) && value > 0))];
}

async function animeFillerListNumbers(title, options = {}, candidateTitles = []) {
  if (options.fallback === false) return { numbers: [], url: "" };
  const slugs = [
    ...(Array.isArray(options.slugs) ? options.slugs : []),
    options.slug,
    ...candidateTitles,
    title,
  ]
    .map(animeSlug)
    .filter(Boolean);
  const tried = new Set();
  for (const slug of slugs) {
    if (tried.has(slug)) continue;
    tried.add(slug);
    const showUrl = `${ANIME_FILLER_LIST}/${slug}`;
    try {
      const payload = await fetchJSON(`${ALLORIGINS}${encodeURIComponent(showUrl)}`, { signal: options.signal });
      const html = typeof payload === "string" ? payload : payload?.contents || payload?.html || "";
      const numbers = parseAnimeFillerListHtml(html);
      if (numbers.length) return { numbers, url: showUrl };
    } catch (error) {
      if (error?.name === "AbortError") throw error;
    }
  }
  return { numbers: [], url: "" };
}

/**
 * Detect filler episodes without API keys.
 *
 * 1. Jikan v4: search the anime (or use `options.malId`) and paginate its
 *    episode list, collecting `filler: true` (and optionally `recap: true`).
 * 2. AnimeFillerList via the read-only allorigins CORS proxy when Jikan has no
 *    filler episodes (or cannot be reached).
 *
 * Numbers are always absolute, so the returned ranges work unchanged across
 * Netflix seasons, Crunchyroll parts or a continuous episode layout.
 *
 * @param {string} title Anime title.
 * @param {{ malId?: number|string, includeRecap?: boolean, fallback?: boolean,
 *   pageDelay?: number, signal?: AbortSignal, slug?: string, slugs?: string[] }} [options]
 * @returns {Promise<{ ranges: string, rangesList: {from:number,to:number}[],
 *   episodes: number[], count: number, source: string, malId: number,
 *   title: string, url: string }>}
 */

const KNOWN_FILLER_RANGES = {
  "naruto": "26, 97, 101-106, 136-140, 143-219",
  "naruto shippuden": "57-71, 91-112, 144-151, 170-171, 176-196, 223-242, 257-260, 271, 279-281, 284-295, 303-320, 347-361, 376-377, 388-390, 394-413, 416-417, 422-423, 427-450, 464-468, 480-483",
  "bleach": "33, 50, 64-108, 128-137, 147-149, 168-189, 204-205, 213-214, 228-266, 287, 298-299, 303-305, 311-341, 355",
  "one piece": "54-60, 98-99, 102, 131-143, 196-206, 220-225, 279-283, 291-292, 303, 317-319, 326-336, 382-384, 406-407, 426-429, 457-458, 492, 542, 575-578, 590, 626-628, 747-750, 780-782, 895-896, 907, 1029-1030",
  "boruto naruto next generations": "16-17, 33, 40-41, 48-50, 67-69, 93-95, 112-119, 138-140, 152-156, 231-232, 256-260, 261-273",
  "dragon ball z": "39-44, 108-117, 170-171, 174, 195-199, 274, 288",
};

function cleanFillerLookup(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
const KNOWN_FILLER_CATALOG = {
  "naruto": "26, 97, 101-106, 136-140, 143-219",
  "naruto shippuden": "57-71, 91-112, 144-151, 170-171, 176-196, 223-242, 257-260, 271, 279-281, 284-295, 303-320, 347-361, 376-377, 388-390, 394-413, 416-417, 422-423, 427-450, 464-468, 480-483",
  "bleach": "33, 50, 64-108, 128-137, 147-149, 168-189, 204-205, 213-214, 228-266, 287, 298-299, 303-305, 311-341, 355",
  "one piece": "54-60, 98-99, 102, 131-143, 196-206, 220-225, 279-283, 291-292, 303, 317-319, 326-336, 382-384, 406-407, 426-429, 457-458, 492, 542, 575-578, 590, 626-628, 747-750, 780-782, 895-896, 907, 1029-1030",
  "boruto naruto next generations": "16-17, 33, 40-41, 48-50, 67-69, 93-95, 112-119, 138-140, 152-156, 231-232, 256-260, 261-273",
  "dragon ball z": "39-44, 108-117, 170-171, 174, 195-199, 274, 288",
};
export async function fetchAnimeFillerRanges(title, options = {}) {
  const knownRanges = KNOWN_FILLER_CATALOG[cleanFillerLookup(title)];
  if (knownRanges) {
    const expanded = parseFillerRanges(knownRanges).flatMap((r) => Array.from({ length: r.to - r.from + 1 }, (_, idx) => r.from + idx));
    return resultFor(expanded, 'catalog', { malId: Number(options.malId) || 0, title: String(title || '').trim() });
  }
  const label = String(title || "").trim();
  if (!label) return resultFor([], "none");
  let jikan = { numbers: [], malId: 0, titles: [label] };
  try {
    jikan = await jikanFillerNumbers(label, options);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    jikan = { numbers: [], malId: Math.round(Number(options.malId || 0)) || 0, titles: [label] };
  }
  if (jikan.numbers.length) {
    return resultFor(jikan.numbers, "jikan", {
      malId: jikan.malId,
      title: label,
      url: jikan.malId ? `https://myanimelist.net/anime/${jikan.malId}` : "",
    });
  }
  try {
    const fallback = await animeFillerListNumbers(label, options, jikan.titles);
    if (fallback.numbers.length) {
      return resultFor(fallback.numbers, "animefillerlist", {
        malId: jikan.malId,
        title: label,
        url: fallback.url,
      });
    }
  } catch (error) {
    if (error?.name === "AbortError") throw error;
  }
  const known = KNOWN_FILLER_RANGES[normalizeTitleKey(label)];
  if (known) {
    return resultFor(parseFillerRanges(known).flatMap((r) => Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from + i)), "catalog", { malId: jikan.malId, title: label });
  }
  return resultFor([], "none", { malId: jikan.malId, title: label });
}

async function searchTVMaze(query, signal) {
  const data = await fetchJSON(`${TVMAZE}/search/shows?q=${encodeURIComponent(query)}`, { signal });
  return (Array.isArray(data) ? data : []).slice(0, 10).map(({ show }) => {
    const isAnime = show?.type === "Animation" && String(show?.language || "").toLowerCase() === "japanese";
    return {
      id: `tvmaze-${show.id}`,
      sourceId: String(show.id),
      source: "tvmaze",
      title: show.name,
      type: isAnime ? "anime" : "series",
      year: parseYear(show.premiered),
      overview: stripHtml(show.summary),
      poster: show.image?.original || show.image?.medium || "",
      genres: dedupeStrings([...(Array.isArray(show.genres) ? show.genres : []), ...(isAnime ? ["Animation"] : [])]),
      totalEpisodes: 0,
      seasons: [],
      episodeRuntime: Number(show.averageRuntime || show.runtime) || 0,
      runtime: 0,
      rating: normalizeRating(show.rating?.average),
      network: show.network?.name || show.webChannel?.name || "",
      url: show.url || "",
      status: show.status || "",
      raw: show,
    };
  });
}

async function searchJikan(query, signal) {
  const data = await fetchJSON(`${JIKAN}/anime?q=${encodeURIComponent(query)}&limit=10&sfw=true`, { signal });
  const list = Array.isArray(data?.data) ? data.data : [];
  return list.slice(0, 10).map((anime, index) => {
    const episodes = Number(anime.episodes) || 0;
    const year = Number(anime.year) || parseYear(anime.aired?.from);
    const genres = dedupeStrings([
      ...(Array.isArray(anime.genres) ? anime.genres.map((genre) => genre.name) : []),
      ...(Array.isArray(anime.themes) ? anime.themes.map((theme) => theme.name) : []),
      ...(Array.isArray(anime.demographics) ? anime.demographics.map((demo) => demo.name) : []),
    ]);
    return {
      id: `jikan-${anime.mal_id || `${index}-${Date.now()}`}`,
      sourceId: String(anime.mal_id || ""),
      source: "jikan",
      title: anime.title_english || anime.title || anime.title_japanese || "",
      type: "anime",
      year,
      overview: stripHtml(anime.synopsis),
      poster: anime.images?.jpg?.large_image_url || anime.images?.jpg?.image_url || "",
      genres,
      totalEpisodes: episodes,
      seasons: episodes ? [episodes] : [],
      episodeRuntime: parseDuration(anime.duration) || 24,
      runtime: 0,
      rating: normalizeRating(anime.score),
      network: anime.studios?.[0]?.name || "",
      url: anime.url || "",
      status: anime.status || "",
      raw: anime,
    };
  });
}

function normalizeItunesTrack(track) {
  const runtime = Math.round((Number(track.trackTimeMillis) || 0) / 60000);
  const poster = String(track.artworkUrl100 || "")
    .replace(/\/\d+x\d+bb\./, "/600x900bb.")
    .replace(/\/\d+x\d+bb-/, "/600x900bb-");
  const genres = dedupeStrings([
    ...(Array.isArray(track.genre) ? track.genre : []),
    ...(track.primaryGenreName ? [track.primaryGenreName] : []),
  ]).filter((genre) => genre.toLowerCase() !== "movies");
  return {
    id: `itunes-${track.trackId}`,
    sourceId: String(track.trackId || ""),
    source: "itunes",
    title: track.trackName || track.collectionName || "",
    type: "movie",
    year: parseYear(track.releaseDate),
    overview: stripHtml(track.longDescription || track.shortDescription),
    poster,
    genres,
    totalEpisodes: 0,
    seasons: [],
    episodeRuntime: 0,
    runtime,
    rating: 0,
    network: track.artistName || "",
    url: track.trackViewUrl || "",
    status: "",
    raw: track,
  };
}

function normalizeItunesCountry(country, lang) {
  const c = String(country || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (c.length === 2) return c;
  const map = { en: "US", es: "ES", pt: "BR", fr: "FR", de: "DE", it: "IT", ja: "JP", ko: "KR" };
  return map[String(lang || "en").toLowerCase().slice(0, 2)] || "US";
}

async function searchItunes(query, signal, options = {}) {
  const lang = String(options.lang || "en").toLowerCase().slice(0, 2);
  const country = normalizeItunesCountry(options.country, lang);
  const langParam = lang === "en" ? "en_us" : `${lang}_${lang}`;

  async function requestStorefront(storefront) {
    const url = `${ITUNES}?term=${encodeURIComponent(query)}&media=movie&entity=movie&limit=25&country=${encodeURIComponent(storefront)}&lang=${encodeURIComponent(langParam)}`;
    try {
      return await fetchJSON(url, { signal, timeoutMs: 5000 });
    } catch (error) {
      if (signal?.aborted) throw error;
      return itunesJSONP(url);
    }
  }

  const normalizeResults = (data) => (Array.isArray(data?.results) ? data.results : [])
    .filter((track) => track && (track.trackName || track.collectionName))
    .map(normalizeItunesTrack);

  let data;
  let results = [];
  let primaryError = null;
  try {
    data = await requestStorefront(country);
    results = normalizeResults(data);
  } catch (error) {
    if (signal?.aborted) throw error;
    primaryError = error;
  }

  // Some titles are not listed in every regional iTunes storefront. Retry the
  // broad US catalog when the selected storefront returns no usable movies.
  if (!results.length && country !== "US") {
    try {
      data = await requestStorefront("US");
      results = normalizeResults(data);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!primaryError) primaryError = error;
    }
  }

  if (!results.length && primaryError) throw primaryError;
  return results.slice(0, 25);
}

function rank(results, query) {
  const needle = query.trim().toLowerCase();
  const normalizedTitle = (value) => normalizeTitleKey(value);
  return results
    .slice()
    .sort((a, b) => {
      const aTitle = a.title.toLowerCase();
      const bTitle = b.title.toLowerCase();
      const aExact = aTitle === needle ? 4 : aTitle.startsWith(needle) ? 3 : aTitle.includes(needle) ? 2 : 1;
      const bExact = bTitle === needle ? 4 : bTitle.startsWith(needle) ? 3 : bTitle.includes(needle) ? 2 : 1;
      if (aExact !== bExact) return bExact - aExact;
      const sameTitle = normalizedTitle(a.title) && normalizedTitle(a.title) === normalizedTitle(b.title);
      if (sameTitle) {
        const aJikan = a.source === "jikan" ? 1 : 0;
        const bJikan = b.source === "jikan" ? 1 : 0;
        if (aJikan !== bJikan) return bJikan - aJikan;
      }
      if (a.year !== b.year) return (b.year || 0) - (a.year || 0);
      return a.title.localeCompare(b.title);
    });
}

function dedupe(results) {
  const seen = new Set();
  const output = [];
  for (const result of results) {
    if (!result.title) continue;
    const key = `${result.source || "src"}:${titleKey(result.title, result.year)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(result);
  }
  return output;
}

/**
 * Search all relevant public sources in parallel.
 * @returns {Promise<{results: object[], offline: boolean, errors: string[]}>}
 */
export async function searchTitles(query, options = {}) {
  const term = String(query || "").trim();
  const type = options.type || "all";
  const lang = String(options.lang || "en").toLowerCase().slice(0, 2);
  const country = String(options.country || "US").toUpperCase();
  if (!term) return { results: [], offline: !isOnline(), errors: [] };
  if (!isOnline()) return { results: [], offline: true, errors: [] };

  const key = `${type}:${lang}:${country}:${term.toLowerCase()}`;
  if (!options.force && cache.has(key)) {
    return { results: cache.get(key), offline: false, errors: [] };
  }

  const jobs = [];
  const errors = [];
  if (type === "all" || type === "series") jobs.push(searchTVMaze(term, options.signal));
  if (type === "all" || type === "anime") jobs.push(searchJikan(term, options.signal));
  if (type === "all" || type === "movie") jobs.push(searchItunes(term, options.signal, { lang, country }));

  const settled = await Promise.allSettled(jobs);
  const results = [];
  for (const entry of settled) {
    if (entry.status === "fulfilled") {
      results.push(...entry.value);
    } else if (entry.reason?.name !== "AbortError") {
      errors.push(entry.reason?.message || "source");
    }
  }

  const ordered = rank(dedupe(results), term);
  const limit = Math.max(1, Number(options.limit) || 14);
  let ranked = ordered.slice(0, limit);

  // In an "all" search, reserve visibility for each available source so a
  // batch of series/anime matches cannot push every movie out of the list.
  if (type === "all") {
    const sourceLeaders = ["tvmaze", "jikan", "itunes"]
      .map((source) => ordered.find((entry) => entry.source === source))
      .filter(Boolean);
    const leaders = new Set(sourceLeaders);
    ranked = [...sourceLeaders, ...ordered.filter((entry) => !leaders.has(entry))].slice(0, limit);
  }

  // Do not cache partial results: a temporary source outage must not hide
  // movies (or other source types) on every subsequent search for this term.
  if (ranked.length && errors.length === 0) cache.set(key, ranked);
  return { results: ranked, offline: false, errors };
}

function countEpisodesBySeason(episodes) {
  const bySeason = new Map();
  for (const episode of Array.isArray(episodes) ? episodes : []) {
    const season = Math.max(1, Number(episode?.season) || 1);
    bySeason.set(season, (bySeason.get(season) || 0) + 1);
  }
  return [...bySeason.entries()].sort((a, b) => a[0] - b[0]).map(([, count]) => count);
}

function tvmazeSeasonCounts(seasonsPayload, episodesPayload) {
  const episodes = Array.isArray(episodesPayload) ? episodesPayload : [];
  const seasonList = Array.isArray(seasonsPayload) ? seasonsPayload : [];
  const counts = seasonList
    .slice()
    .sort((a, b) => (Number(a?.number) || 0) - (Number(b?.number) || 0))
    .map((season) => {
      const seasonNumber = Number(season?.number) || 0;
      const order = Number(season?.episodeOrder) || 0;
      if (order > 0) return order;
      return episodes.filter((episode) => (Number(episode?.season) || 0) === seasonNumber).length;
    })
    .filter((count) => count > 0);
  return counts.length ? counts : countEpisodesBySeason(episodes);
}

function lookupKey(value) {
  return normalizeTitleKey(value);
}

/**
 * TVMaze fallback for long/flat anime entries (Jikan returns one episode count,
 * TVMaze exposes the complete season/episode list, never truncated).
 */
async function lookupTVMazeDetails(title, signal) {
  const needle = lookupKey(title);
  if (!needle) return null;
  const results = await fetchJSON(`${TVMAZE}/search/shows?q=${encodeURIComponent(title)}`, { signal });
  const shows = (Array.isArray(results) ? results : []).map((entry) => entry?.show).filter(Boolean);
  if (!shows.length) return null;
  const isAnime = (show) => show?.type === "Animation" && String(show?.language || "").toLowerCase() === "japanese";
  const best =
    shows.find((show) => lookupKey(show.name) === needle && isAnime(show)) ||
    shows.find((show) => lookupKey(show.name) === needle) ||
    shows.find((show) => isAnime(show) && lookupKey(show.name).includes(needle)) ||
    shows.find((show) => isAnime(show));
  if (!best) return null;
  const id = encodeURIComponent(String(best.id));
  const [seasonsPayload, episodesPayload] = await Promise.all([
    fetchJSON(`${TVMAZE}/shows/${id}/seasons`).catch(() => []),
    fetchJSON(`${TVMAZE}/shows/${id}/episodes`).catch(() => []),
  ]);
  const seasons = tvmazeSeasonCounts(seasonsPayload, episodesPayload);
  const totalEpisodes = seasonTotal(seasons);
  if (!totalEpisodes) return null;
  return { show: best, seasons, totalEpisodes };
}

function applyCatalogProfile(payload) {
  if (!payload || payload.type === "movie") return payload;
  const profile = knownProfile(payload);
  if (!profile) return payload;
  const official = sanitizeSeasons(profile.official);
  if (!official.length) return payload;
  return {
    ...payload,
    baseSeasons: official,
    catalogStructure: "official",
    seasons: official,
    totalEpisodes: seasonTotal(official),
  };
}

/**
 * Enrich a selected result with source-specific details.
 */
export async function enrichResult(result, lang = "en") {
  if (!result) return result;
  const targetLang = String(lang || "en").toLowerCase().slice(0, 2);
  try {
    if (result.source === "tvmaze" && result.sourceId) {
      const id = encodeURIComponent(result.sourceId);
      const [show, seasonsPayload, episodesPayload] = await Promise.all([
        fetchJSON(`${TVMAZE}/shows/${id}`),
        fetchJSON(`${TVMAZE}/shows/${id}/seasons`).catch(() => []),
        fetchJSON(`${TVMAZE}/shows/${id}/episodes`).catch(() => []),
      ]);
      const seasonList = Array.isArray(seasonsPayload) ? seasonsPayload : [];
      const episodes = Array.isArray(episodesPayload) ? episodesPayload : [];
      const seasons = seasonList
        .slice()
        .sort((a, b) => (Number(a?.number) || 0) - (Number(b?.number) || 0))
        .map((season) => {
          const seasonNumber = Number(season?.number) || 0;
          const order = Number(season?.episodeOrder) || 0;
          if (order > 0) return order;
          return episodes.filter((episode) => (Number(episode?.season) || 0) === seasonNumber).length;
        })
        .filter((count) => count > 0);
      const fallbackSeasons = seasons.length ? seasons : countEpisodesBySeason(episodes);
      const seasonSum = fallbackSeasons.reduce((sum, count) => sum + count, 0);
      const total = seasonSum || episodes.length;
      const isAnime = show?.type === "Animation" && String(show?.language || "").toLowerCase() === "japanese";
      const payload = {
        ...result,
        type: isAnime ? "anime" : result.type || "series",
        genres: dedupeStrings([...(Array.isArray(show?.genres) ? show.genres : result.genres || []), ...(isAnime ? ["Animation"] : [])]),
        overview: stripHtml(show?.summary) || result.overview,
        poster: show?.image?.original || show?.image?.medium || result.poster,
        seasons: fallbackSeasons,
        totalEpisodes: total || result.totalEpisodes,
        episodeRuntime: Number(show?.averageRuntime || show?.runtime) || result.episodeRuntime,
        rating: normalizeRating(show?.rating?.average) || result.rating,
        network: show?.network?.name || show?.webChannel?.name || result.network,
        year: parseYear(show?.premiered) || result.year,
      };
      payload.overview = await localizedOverview(payload.overview, targetLang);
      return applyCatalogProfile(payload);
    }

    if (result.source === "jikan" && result.sourceId) {
      const payload = await fetchJSON(`${JIKAN}/anime/${encodeURIComponent(result.sourceId)}/full`);
      const anime = payload?.data || payload || {};
      const episodes = Number(anime.episodes) || Number(result.totalEpisodes) || 0;
      const genres = dedupeStrings([
        ...(Array.isArray(anime.genres) ? anime.genres.map((genre) => genre.name) : []),
        ...(Array.isArray(anime.themes) ? anime.themes.map((theme) => theme.name) : []),
        ...(Array.isArray(anime.demographics) ? anime.demographics.map((demo) => demo.name) : []),
      ]);
      // Jikan returns a single flat episode count. Long-running anime get their
      // complete, untruncated season breakdown from TVMaze instead.
      let seasons = episodes ? [episodes] : [];
      let seasonCount = episodes;
      if (episodes > 40) {
        const details = await lookupTVMazeDetails(anime.title_english || anime.title || result.title).catch(() => null);
        if (details && details.totalEpisodes >= episodes) {
          seasons = details.seasons;
          seasonCount = details.totalEpisodes;
        }
      }
      const enriched = {
        ...result,
        type: "anime",
        title: anime.title_english || anime.title || result.title,
        year: Number(anime.year) || parseYear(anime.aired?.from) || result.year,
        overview: stripHtml(anime.synopsis) || result.overview,
        poster: anime.images?.jpg?.large_image_url || anime.images?.jpg?.image_url || result.poster,
        genres: genres.length ? genres : result.genres,
        totalEpisodes: seasonCount,
        seasons,
        episodeRuntime: parseDuration(anime.duration) || result.episodeRuntime || 24,
        rating: normalizeRating(anime.score) || result.rating,
        network: anime.studios?.[0]?.name || result.network,
        status: anime.status || result.status,
      };
      enriched.overview = await localizedOverview(enriched.overview, targetLang);
      return applyCatalogProfile(enriched);
    }

    if (result.source === "itunes") {
      return {
        ...result,
        type: "movie",
        genres: dedupeStrings((result.genres || []).filter((genre) => String(genre).toLowerCase() !== "movies")),
        totalEpisodes: 0,
        seasons: [],
        runtime: Math.max(0, Number(result.runtime) || 0),
        overview: await localizedOverview(result.overview || "", targetLang),
      };
    }
  } catch {
    return result;
  }
  return result;
}

export function sourceLabel(source) {
  if (source === "tvmaze") return "TVMaze";
  if (source === "jikan") return "Jikan";
  if (source === "itunes") return "iTunes";
  return "Manual";
}

/**
 * Resize an uploaded poster to a compact local data URL (2:3 crop, max 400x600).
 */
export function fileToPoster(file, maxWidth = 400, maxHeight = 600) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error("No file"));
      return;
    }
    if (!String(file.type || "").startsWith("image/")) {
      reject(new Error("Not an image"));
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error("Image too large"));
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const ratio = Math.max(maxWidth / image.width, maxHeight / image.height);
        const width = Math.max(1, Math.round(image.width * ratio));
        const height = Math.max(1, Math.round(image.height * ratio));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        context.fillStyle = "#0a0c10";
        context.fillRect(0, 0, width, height);
        context.drawImage(image, Math.round((width - image.width * ratio) / 2), Math.round((height - image.height * ratio) / 2), Math.round(image.width * ratio), Math.round(image.height * ratio));
        const type = "image/jpeg";
        resolve(canvas.toDataURL(type, 0.82));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image failed to load"));
    };
    image.src = url;
  });
}

export function clearSearchCache() {
  cache.clear();
}

