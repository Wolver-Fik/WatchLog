/**
 * WatchLog scraper â€” public, key-free metadata sources.
 * TVMaze (series/anime detection), Jikan (anime), iTunes (movies). Manual entry always wins.
 */

import { knownProfile, seasonTotal, sanitizeSeasons } from "./catalog.js";

const TVMAZE = "https://api.tvmaze.com";
const JIKAN = "https://api.jikan.moe/v4";
const ITUNES = "https://itunes.apple.com/search";

const cache = new Map();
let jsonpCounter = 0;

export function isOnline() {
  try {
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

function withTimeout(ms = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

async function fetchJSON(url, { signal } = {}) {
  const timeout = withTimeout();
  const combined = signal || timeout.signal;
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
    const timer = setTimeout(() => cleanup(new Error("JSONP timeout")), 9000);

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
  const timer = setTimeout(() => controller.abort(), 3000);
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
  return `${String(title).toLowerCase().replace(/[^a-z0-9]+/g, "")}|${year || ""}`;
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
  const url = `${ITUNES}?term=${encodeURIComponent(query)}&media=movie&entity=movie&limit=10&country=${encodeURIComponent(country)}&lang=${encodeURIComponent(langParam)}`;
  let data;
  try {
    data = await fetchJSON(url, { signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    data = await itunesJSONP(url);
  }
  return (Array.isArray(data?.results) ? data.results : [])
    .filter((track) => track && (track.trackName || track.collectionName))
    .slice(0, 10)
    .map(normalizeItunesTrack);
}

function rank(results, query) {
  const needle = query.trim().toLowerCase();
  const normalizedTitle = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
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

  const ranked = rank(dedupe(results), term).slice(0, options.limit || 14);
  if (ranked.length) cache.set(key, ranked);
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
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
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

