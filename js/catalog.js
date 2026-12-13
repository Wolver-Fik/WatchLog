/**
 * WatchLog catalog structures.
 *
 * A title can be grouped differently by each streaming platform. Progress is
 * always stored as an absolute episode number, so switching between structures
 * is lossless: the same episode is re-located in the new season/part layout.
 */

export const STRUCTURE_IDS = ["official", "netflix", "crunchyroll", "continuous", "custom"];

/**
 * 21 television seasons used by TV / Netflix for Naruto Shippuden (500 eps).
 * Season 20 closes at episode 459 and season 21 covers 460-500.
 */
export const NARUTO_NETFLIX_SEASONS = [
  32, 21, 18, 17, 24, 31, 8, 24, 21, 25, 21, 33, 20, 26, 28, 13, 11, 21, 20, 45, 41,
];

/**
 * 29 story sagas / parts used by Crunchyroll for Naruto Shippuden (500 eps).
 * The final 41 episodes are split into shorter Crunchyroll-style parts so the
 * layout always adds up to the complete 500-episode run.
 */
export const NARUTO_CRUNCHYROLL_SEASONS = [
  32, 21, 18, 17, 24, 31, 8, 24, 21, 25, 21, 33, 20, 26, 28, 13, 11, 21, 20, 28, 17,
  6, 5, 5, 5, 5, 5, 5, 5,
];

const KNOWN_PROFILES = [
  {
    id: "naruto-shippuden",
    matches: (key) => key.includes("naruto") && /shipp?u+den/.test(key),
    official: NARUTO_NETFLIX_SEASONS,
    netflix: NARUTO_NETFLIX_SEASONS,
    crunchyroll: NARUTO_CRUNCHYROLL_SEASONS,
  },
];

const STRUCTURE_KEYS = {
  official: "catalog.structure.official",
  netflix: "catalog.structure.netflix",
  crunchyroll: "catalog.structure.crunchyroll",
  continuous: "catalog.structure.continuous",
  custom: "catalog.structure.custom",
};

function toCount(value) {
  if (value && typeof value === "object") {
    return Number(value.count ?? value.episodes ?? value.total ?? value.length ?? 0);
  }
  return Number(value);
}

export function sanitizeSeasons(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(toCount)
    .map((count) => Math.max(0, Math.round(Number.isFinite(count) ? count : 0)))
    .filter((count) => count > 0);
}

export function seasonTotal(seasons) {
  return sanitizeSeasons(seasons).reduce((sum, count) => sum + count, 0);
}

export function normalizeStructureId(value) {
  const key = String(value || "").toLowerCase();
  return STRUCTURE_IDS.includes(key) ? key : "official";
}

export function structureLabelKey(value) {
  return STRUCTURE_KEYS[normalizeStructureId(value)] || STRUCTURE_KEYS.official;
}

export function normalizeTitleKey(value) {
  return String(value?.title ?? value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export function structureKey(title) {
  return normalizeTitleKey(title);
}

export function knownProfile(title) {
  const key = structureKey(title);
  if (!key) return null;
  return KNOWN_PROFILES.find((profile) => profile.matches(key)) || null;
}

export function baseSeasonsForTitle(title) {
  const profile = knownProfile(title);
  if (profile) return profile.official.slice();
  const base = sanitizeSeasons(title?.baseSeasons);
  if (base.length) return base;
  return sanitizeSeasons(title?.seasons);
}

export function structureOptions(title) {
  const profile = knownProfile(title);
  const options = [{ id: "official", labelKey: STRUCTURE_KEYS.official }];
  if (profile) {
    options.push({ id: "netflix", labelKey: STRUCTURE_KEYS.netflix });
    options.push({ id: "crunchyroll", labelKey: STRUCTURE_KEYS.crunchyroll });
  }
  options.push({ id: "continuous", labelKey: STRUCTURE_KEYS.continuous });
  options.push({ id: "custom", labelKey: STRUCTURE_KEYS.custom });
  return options;
}

export function seasonsForStructure(title, structureId) {
  const structure = normalizeStructureId(structureId);
  const profile = knownProfile(title);
  const base = baseSeasonsForTitle(title);
  const total = seasonTotal(base) || Math.max(0, Math.round(Number(title?.totalEpisodes) || 0));

  if (profile) {
    if (structure === "official" || structure === "netflix") return profile.official.slice();
    if (structure === "crunchyroll") return profile.crunchyroll.slice();
  }
  if (structure === "continuous") {
    return total > 0 ? [total] : base.slice();
  }
  if (structure === "custom") {
    const custom = sanitizeSeasons(title?.catalogCustomSeasons);
    return custom.length ? custom : base.slice();
  }
  return base.slice();
}

export function absoluteEpisode(seasons, season, episode) {
  const list = sanitizeSeasons(seasons);
  if (!list.length) return Math.max(1, Math.round(Number(episode) || 1));
  const index = Math.min(list.length, Math.max(1, Math.round(Number(season) || 1)));
  let sum = 0;
  for (let i = 0; i < index - 1; i += 1) sum += list[i];
  return sum + Math.max(1, Math.round(Number(episode) || 1));
}

export function positionForAbsolute(seasons, absolute) {
  const list = sanitizeSeasons(seasons);
  const total = seasonTotal(list);
  const raw = Math.max(1, Math.round(Number(absolute) || 1));
  const safe = total ? Math.min(raw, total) : raw;
  if (!list.length) return { season: 1, episode: safe };
  let remaining = safe;
  for (let index = 0; index < list.length; index += 1) {
    if (remaining <= list[index]) return { season: index + 1, episode: remaining };
    remaining -= list[index];
  }
  return { season: list.length, episode: list[list.length - 1] };
}

export function convertPosition(fromSeasons, toSeasons, season, episode) {
  const global = absoluteEpisode(fromSeasons, season, episode);
  const total = seasonTotal(toSeasons);
  const safe = total ? Math.min(Math.max(1, global), total) : global;
  const position = positionForAbsolute(toSeasons, safe);
  return { global: safe, season: position.season, episode: position.episode };
}

export function defaultStructureForPlatform(platform, title) {
  const profile = knownProfile(title);
  if (!profile) return "official";
  const key = String(platform || "").toLowerCase();
  if (/crunchy/.test(key)) return "crunchyroll";
  if (/netflix/.test(key)) return "netflix";
  return "official";
}

/**
 * Return a new title object with its active structure changed. The absolute
 * episode is preserved, then re-located inside the target season layout.
 */
export function applyStructure(title, structureId, options = {}) {
  const structure = normalizeStructureId(structureId);
  const current = sanitizeSeasons(title?.seasons);
  const from = current.length ? current : baseSeasonsForTitle(title);
  const explicit = sanitizeSeasons(options.seasons);
  const target = explicit.length ? explicit : seasonsForStructure({ ...title, seasons: from }, structure);
  const global = absoluteEpisode(from, title?.season, title?.episode);
  const total = seasonTotal(target);
  const safe = total ? Math.min(Math.max(1, global), total) : Math.max(1, global);
  const position = positionForAbsolute(target, safe);

  return {
    ...title,
    catalogStructure: structure,
    baseSeasons: baseSeasonsForTitle(title),
    catalogCustomSeasons: structure === "custom" ? target : sanitizeSeasons(title?.catalogCustomSeasons),
    seasons: target,
    totalEpisodes: total,
    season: position.season,
    episode: position.episode,
  };
}
