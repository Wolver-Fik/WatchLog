/**
 * WatchLog storage â€” IndexedDB first, localStorage as a resilient fallback.
 *
 * Public state shape:
 * {
 *   version: 1,
 *   titles: Title[],
 *   settings: { lang, locale, theme, lastView, demo, installed },
 *   meta: { createdAt, updatedAt, firstRun, migrated }
 * }
 */

const DB_NAME = "watchlog";
const DB_VERSION = 1;
const STORE = "library";
const STATE_KEY = "state";
const LEGACY_KEY = "watchlog.v1";
const FALLBACK_KEY = "watchlog.fallback.v1";
const LEGACY_SCAN = /^watchlog/i;

export const RATING_MAX = 10;
export const STATUSES = ["watching", "planned", "completed", "paused", "dropped"];
export const TYPES = ["series", "movie", "anime"];
export const THEMES = ["crimson", "copper", "emerald", "sapphire", "violet"];

let dbPromise = null;
let mode = "indexeddb";

export function createId(prefix = "wl") {
  try {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    /* no-op */
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nowISO() {
  return new Date().toISOString();
}

export function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

export function defaultState() {
  return {
    version: 1,
    titles: [],
    settings: {
      lang: "auto",
      locale: null,
      theme: "crimson",
      lastView: "catalog",
      demo: false,
      installed: false,
    },
    meta: {
      createdAt: null,
      updatedAt: null,
      firstRun: true,
      migrated: false,
    },
  };
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeSeasons(value) {
  const list = asArray(value)
    .flatMap((entry) => {
      if (typeof entry === "number") return [entry];
      if (typeof entry === "string") {
        return entry
          .split(/[,\s]+/)
          .map((part) => part.trim())
          .filter(Boolean)
          .map(Number);
      }
      if (entry && typeof entry === "object") {
        return [entry.count ?? entry.episodes ?? entry.total ?? 0];
      }
      return [];
    })
    .map((entry) => Math.max(0, Math.round(Number(entry) || 0)))
    .filter((entry) => entry > 0);
  return list;
}

const CATALOG_STRUCTURES = ["official", "netflix", "crunchyroll", "continuous", "custom"];

function normalizeCatalogStructure(value) {
  const key = String(value || "").toLowerCase();
  return CATALOG_STRUCTURES.includes(key) ? key : "official";
}

function normalizeType(value) {
  const key = String(value || "").toLowerCase();
  if (key === "movie" || key === "film" || key === "pelicula" || key === "pelÃ­cula") return "movie";
  if (key === "anime" || key === "animation") return "anime";
  return "series";
}

function normalizeStatus(value) {
  const key = String(value || "").toLowerCase();
  if (key === "completed" || key === "complete" || key === "done" || key === "finished" || key === "watched" || key === "seen") {
    return "completed";
  }
  if (key === "paused" || key === "hold" || key === "on-hold") return "paused";
  if (key === "dropped" || key === "abandoned") return "dropped";
  if (key === "planned" || key === "plan" || key === "watchlist" || key === "pending") return "planned";
  return "watching";
}

function normalizeRatings(rawRating, legacy) {
  let rating = Number(rawRating);
  if (!Number.isFinite(rating) || rating < 0) rating = 0;
  if (legacy && rating > 0 && rating <= 5) rating *= 2;
  return clamp(Math.round(rating), 0, RATING_MAX);
}

function normalizeFiller(value) {
  const list = Array.isArray(value) ? value : [];
  return list
    .map((range) => {
      if (Array.isArray(range)) {
        return { from: Math.max(1, Math.round(Number(range[0]) || 1)), to: Math.max(1, Math.round(Number(range[1]) || 1)) };
      }
      if (range && typeof range === "object") {
        const from = Math.max(1, Math.round(Number(range.from ?? range.start ?? range[0]) || 1));
        const to = Math.max(1, Math.round(Number(range.to ?? range.end ?? range[1]) || 1));
        return { from: Math.min(from, to), to: Math.max(from, to), status: range.status === "skipped" ? "skipped" : "watched" };
      }
      return null;
    })
    .filter((range) => range && range.to >= range.from)
    .sort((a, b) => a.from - b.from);
}

export function normalizeActivityByYear(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const out = {};
  for (const [year, entry] of Object.entries(source)) {
    if (!/^\d{4}$/.test(year)) continue;
    const minutes = Math.max(0, Math.round(Number(entry?.minutes ?? entry?.mins ?? 0) || 0));
    const episodes = Math.max(0, Math.round(Number(entry?.episodes ?? entry?.eps ?? 0) || 0));
    if (minutes > 0 || episodes > 0) out[year] = { minutes, episodes };
  }
  return out;
}

export function recordActivity(title, minutesDelta = 0, episodesDelta = 0, at = nowISO()) {
  if (!title || typeof title !== "object") return;
  const minutes = Math.max(0, Math.round(Number(minutesDelta) || 0));
  const episodes = Math.max(0, Math.round(Number(episodesDelta) || 0));
  if (!minutes && !episodes) return;
  const year = String(new Date(at).getFullYear());
  if (!/^\d{4}$/.test(year)) return;
  const map = normalizeActivityByYear(title.activityByYear);
  const current = map[year] || { minutes: 0, episodes: 0 };
  map[year] = {
    minutes: Math.max(0, Math.round(current.minutes + minutes)),
    episodes: Math.max(0, Math.round(current.episodes + episodes)),
  };
  title.activityByYear = map;
  title.lastWatchedAt = at;
}

export function normalizeTitle(raw, options = {}) {
  const legacy = Boolean(options.legacy);
  const source = raw && typeof raw === "object" ? raw : {};
  const type = normalizeType(source.type);
  const seasons = normalizeSeasons(source.seasons ?? source.seasonCounts ?? source.episodesPerSeason);
  const baseSeasons = normalizeSeasons(source.baseSeasons ?? source.officialSeasons ?? source.baseEpisodeCounts);
  const catalogCustomSeasons = normalizeSeasons(source.catalogCustomSeasons ?? source.customSeasons);
  const catalogStructure = normalizeCatalogStructure(source.catalogStructure ?? source.structure);

  const rawSeason = source.season ?? source.currentSeason ?? 1;
  const season = Math.max(1, Math.round(Number(rawSeason) || 1));
  const rawEpisode = source.episode ?? source.currentEpisode ?? source.lastEpisode ?? (type === "movie" ? 0 : 1);
  const episode = Math.max(0, Math.round(Number(rawEpisode) || 0));
  const minute = Math.max(0, Math.round(Number(source.minute ?? source.currentMinute ?? 0) || 0));

  const poster = String(source.poster ?? source.posterUrl ?? source.image ?? "").trim();
  const id = String(source.id ?? "").trim() || createId("title");
  const created = source.createdAt || source.created || nowISO();
  const updated = source.updatedAt || source.updated || created;

  const title = {
    id,
    title: String(source.title ?? source.name ?? "").trim() || (legacy ? "Untitled" : ""),
    type,
    status: normalizeStatus(source.status),
    platform: String(source.platform ?? source.platforms?.[0] ?? "").trim(),
    platforms: asArray(source.platforms ?? source.platform).map(String).filter(Boolean),
    genres: asArray(source.genres ?? source.genre).map((entry) => String(entry).trim()).filter(Boolean),
    year: Math.max(0, Math.round(Number(source.year ?? source.releaseYear ?? 0) || 0)),
    season,
    episode,
    minute,
    seasons,
    baseSeasons: baseSeasons.length ? baseSeasons : seasons,
    catalogStructure,
    catalogCustomSeasons,
    totalEpisodes: Math.max(
      0,
      Math.round(
        Number(
          source.totalEpisodes ??
            source.episodes ??
            (seasons.length ? seasons.reduce((sum, count) => sum + count, 0) : 0),
        ) || 0,
      ),
    ),
    episodeRuntime: Math.max(0, Math.round(Number(source.episodeRuntime ?? source.runtime ?? source.duration ?? 0) || 0)),
    runtime: Math.max(0, Math.round(Number(source.runtime ?? source.movieRuntime ?? 0) || 0)),
    rating: normalizeRatings(source.rating ?? source.score, legacy),
    overview: String(source.overview ?? source.description ?? source.summary ?? "").trim(),
    notes: String(source.notes ?? source.note ?? "").trim(),
    poster,
    posterFallback: String(source.posterFallback ?? source.fallbackPoster ?? "").trim(),
    overviewI18n: source.overviewI18n && typeof source.overviewI18n === "object" ? { ...source.overviewI18n } : undefined,
    notesI18n: source.notesI18n && typeof source.notesI18n === "object" ? { ...source.notesI18n } : undefined,
    filler: normalizeFiller(source.filler ?? source.fillerRanges ?? source.fillers),
    source: String(source.source ?? "manual"),
    demo: Boolean(source.demo),
    rewatchCount: Math.max(0, Math.round(Number(source.rewatchCount ?? 0) || 0)),
    activityByYear: normalizeActivityByYear(source.activityByYear),
    lastWatchedAt: source.lastWatchedAt ? String(source.lastWatchedAt) : null,
    completedAt: source.completedAt ? String(source.completedAt) : null,
    createdAt: String(created),
    updatedAt: String(updated),
  };

  if (!title.platform && title.platforms.length) title.platform = title.platforms[0];
  if (!title.platform) title.platforms = [];
  else if (!title.platforms.length) title.platforms = [title.platform];

  if (title.type === "movie" && !title.runtime) {
    title.runtime = title.episodeRuntime || 0;
  }
  if (!title.totalEpisodes && title.seasons.length) {
    title.totalEpisodes = title.seasons.reduce((sum, count) => sum + count, 0);
  }
  return title;
}

export function normalizeState(raw, options = {}) {
  const base = defaultState();
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const titlesRaw = Array.isArray(raw) ? raw : source.titles ?? source.items ?? source.library ?? [];
  const settings = source.settings && typeof source.settings === "object" ? source.settings : {};
  const meta = source.meta && typeof source.meta === "object" ? source.meta : {};

  const state = {
    version: 1,
    titles: (Array.isArray(titlesRaw) ? titlesRaw : []).map((entry) => normalizeTitle(entry, options)),
    settings: {
      ...base.settings,
      ...settings,
      lang: typeof settings.lang === "string" ? settings.lang : base.settings.lang,
      locale: typeof settings.locale === "string" ? settings.locale : null,
      theme: THEMES.includes(settings.theme) ? settings.theme : base.settings.theme,
      lastView: typeof settings.lastView === "string" ? settings.lastView : base.settings.lastView,
      demo: Boolean(settings.demo ?? source.demo),
      installed: Boolean(settings.installed),
    },
    meta: {
      ...base.meta,
      ...meta,
      createdAt: meta.createdAt || source.createdAt || null,
      updatedAt: meta.updatedAt || source.updatedAt || null,
      firstRun: meta.firstRun !== undefined ? Boolean(meta.firstRun) : !titlesRaw.length,
      migrated: Boolean(meta.migrated ?? options.legacy),
    },
  };

  state.titles = state.titles.filter((title) => title.title);
  return state;
}

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
  }).catch((error) => {
    mode = "local";
    throw error;
  });
  return dbPromise;
}

function idbGet() {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).get(STATE_KEY);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      }),
  );
}

function idbSet(value) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(value, STATE_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

function readJSON(storage, key) {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeFallback(state) {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify({ ...state, meta: { ...state.meta, fallback: true } }));
    return true;
  } catch {
    return false;
  }
}

function clearFallback() {
  try {
    localStorage.removeItem(FALLBACK_KEY);
  } catch {
    /* no-op */
  }
}

function findLegacy() {
  if (typeof localStorage === "undefined") return null;
  const direct = readJSON(localStorage, LEGACY_KEY);
  if (Array.isArray(direct) || (direct && typeof direct === "object")) {
    return { key: LEGACY_KEY, data: direct };
  }
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !LEGACY_SCAN.test(key) || key === FALLBACK_KEY) continue;
      const data = readJSON(localStorage, key);
      if (Array.isArray(data) || (data && typeof data === "object" && (data.titles || data.items))) {
        return { key, data };
      }
    }
  } catch {
    /* no-op */
  }
  return null;
}

function removeLegacy(key) {
  try {
    localStorage.removeItem(key);
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* no-op */
  }
}

/**
 * Load state. Migrates the original prototype key (watchlog.v1) once, then
 * removes it so a stale legacy copy can never overwrite newer data.
 */
export async function loadState() {
  let stored = null;
  try {
    stored = await idbGet();
    mode = "indexeddb";
  } catch {
    mode = "local";
  }

  if (!stored) {
    const fallback = typeof localStorage !== "undefined" ? readJSON(localStorage, FALLBACK_KEY) : null;
    if (fallback) stored = fallback;
  }

  if (stored) {
    const normalized = normalizeState(stored);
    // One-time legacy rating conversion for old fallback payloads.
    if (stored?.meta?.legacyRatings) {
      normalized.titles = normalized.titles.map((title) => ({ ...title, rating: normalizeRatings(title.rating, true) }));
    }
    return normalized;
  }

  const legacy = findLegacy();
  if (legacy) {
    const normalized = normalizeState(legacy.data, { legacy: true });
    normalized.meta = { ...normalized.meta, firstRun: false, migrated: true };
    normalized.titles = normalized.titles.map((title) => ({
      ...title,
      rating: normalizeRatings(title.rating, true),
      demo: false,
    }));
    try {
      await idbSet(normalized);
    } catch {
      writeFallback(normalized);
    }
    removeLegacy(legacy.key);
    return normalized;
  }

  return defaultState();
}

export async function saveState(state) {
  const normalized = normalizeState(state);
  normalized.meta.updatedAt = nowISO();
  if (!normalized.meta.createdAt) normalized.meta.createdAt = normalized.meta.updatedAt;
  normalized.meta.firstRun = false;

  try {
    await idbSet(normalized);
    mode = "indexeddb";
    clearFallback();
    return { ok: true, mode };
  } catch {
    mode = "local";
    const ok = writeFallback(normalized);
    return { ok, mode, error: ok ? null : "storage" };
  }
}

export function getStorageMode() {
  return mode;
}

export async function getStorageEstimate() {
  const result = { usage: 0, quota: 0, supported: false };
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const estimate = await navigator.storage.estimate();
      result.usage = Number(estimate.usage) || 0;
      result.quota = Number(estimate.quota) || 0;
      result.supported = true;
    }
  } catch {
    /* no-op */
  }
  return result;
}

export function exportState(state) {
  const normalized = normalizeState(state);
  return JSON.stringify(
    {
      app: "WatchLog",
      version: 1.5,
      exportedAt: nowISO(),
      ...normalized,
    },
    null,
    2,
  );
}

function extractPayload(raw) {
  if (Array.isArray(raw)) return { titles: raw, settings: undefined, meta: undefined };
  if (!raw || typeof raw !== "object") throw new Error("Unsupported payload");
  if (raw.data && typeof raw.data === "object") return extractPayload(raw.data);
  if (raw.library && typeof raw.library === "object") return extractPayload(raw.library);
  return raw;
}

export function parseImport(text) {
  const raw = typeof text === "string" ? JSON.parse(text) : text;
  const payload = extractPayload(raw);
  if (!payload || typeof payload !== "object") throw new Error("Unsupported payload");
  if (!Array.isArray(payload.titles) && !Array.isArray(payload.items) && !Array.isArray(payload.library)) {
    throw new Error("No titles found");
  }
  return normalizeState(payload);
}

export function mergeStates(current, incoming) {
  const base = normalizeState(current);
  const next = normalizeState(incoming);
  const byId = new Map(base.titles.map((title) => [title.id, title]));
  const bySignature = new Map(
    base.titles.map((title) => [`${title.title.toLowerCase()}|${title.type}|${title.year}`, title.id]),
  );

  for (const title of next.titles) {
    const existingId = byId.has(title.id)
      ? title.id
      : bySignature.get(`${title.title.toLowerCase()}|${title.type}|${title.year}`);
    if (existingId) {
      const existing = byId.get(existingId);
      const newer = String(title.updatedAt) > String(existing.updatedAt) ? title : existing;
      byId.set(existingId, { ...existing, ...newer, id: existingId });
    } else {
      byId.set(title.id, title);
    }
  }

  return normalizeState({
    ...base,
    titles: [...byId.values()],
    settings: { ...base.settings, ...next.settings },
    meta: { ...base.meta, ...next.meta, updatedAt: nowISO() },
  });
}

export async function resetState() {
  clearFallback();
  try {
    localStorage.removeItem(LEGACY_KEY);
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && LEGACY_SCAN.test(key)) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* no-op */
  }

  try {
    if (dbPromise) {
      const db = await dbPromise.catch(() => null);
      if (db) db.close();
    }
  } catch {
    /* no-op */
  }
  dbPromise = null;

  try {
    await new Promise((resolve) => {
      if (typeof indexedDB === "undefined") {
        resolve();
        return;
      }
      const request = indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
  } catch {
    /* no-op */
  }

  mode = "indexeddb";
  return true;
}

export function stateToValidationList(state) {
  return normalizeState(state).titles.map((title) => ({
    id: title.id,
    title: title.title,
    type: title.type,
    status: title.status,
    rating: title.rating,
  }));
}

