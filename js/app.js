/**
 * WatchLog v1.5 — offline-first cinematic tracker.
 * Everything below runs locally; network is only used for optional metadata search.
 */

import {
  SUPPORTED_LANGUAGES,
  LANGUAGE_META,
  detectDeviceLocale,
  getI18n,
  getLanguageName,
  getRegionName,
  setI18nLocale,
  t,
  formatNumber,
  formatDecimal,
  formatDate,
  formatMinutes,
  translateGenre,
} from "./i18n.js";
import {
  createId,
  clamp,
  defaultState,
  normalizeState,
  normalizeTitle,
  loadState,
  saveState,
  getStorageMode,
  getStorageEstimate,
  exportState,
  parseImport,
  mergeStates,
  resetState,
  recordActivity,
  STATUSES,
  THEMES,
} from "./storage.js";
import { createDemoState, getDemoTitles, DEMO_META } from "./demo.js";
import {
  searchTitles,
  enrichResult,
  fetchAnimeFillerRanges,
  parseFillerRanges,
  fileToPoster,
  isOnline,
  sourceLabel,
} from "./scraper.js";
import {
  absoluteEpisode,
  applyStructure,
  baseSeasonsForTitle,
  defaultStructureForPlatform,
  knownProfile,
  normalizeStructureId,
  positionForAbsolute,
  sanitizeSeasons,
  seasonTotal,
  seasonsForStructure,
  structureLabelKey,
  structureOptions,
} from "./catalog.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const els = {
  tabs: $("#tabs"),
  view: $("#view"),
  lang: $("#langSelect"),
  themeBtn: $("#themeBtn"),
  installBtn: $("#installBtn"),
  settingsBtn: $("#settingsBtn"),
  modal: $("#modal"),
  modalCard: $("#modalCard"),
  modalEyebrow: $("#modalEyebrow"),
  modalTitle: $("#modalTitle"),
  modalBody: $("#modalBody"),
  toast: $("#toast"),
  banner: $("#demoBanner"),
  offlineChip: $("#offlineChip"),
};

const THEME_COLORS = {
  crimson: "#0a0c10",
  copper: "#0a0c10",
  emerald: "#0a0c10",
  sapphire: "#0a0c10",
  violet: "#0a0c10",
};

const REFRESH_DEBOUNCE = 120;

let state = defaultState();
let ready = false;
let deferredPrompt = null;
let lastFocused = null;
let toastTimer = 0;
let confirmHandler = null;
let searchResults = [];
let searchAbort = null;
let draftFiller = [];
let pendingImportFile = null;
let reportState = null;
let refreshTimer = 0;

const ui = {
  view: "catalog",
  featured: "all",
  filters: { q: "", type: "all", status: "all", platform: "all", genre: "all" },
  sort: "recent",
};

/* --------------------------------------------------------------------------
   Utilities
   -------------------------------------------------------------------------- */

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

function icon(name, extra = "") {
  return `<svg class="icon ${extra}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function int(value, fallback = 0) {
  return Math.round(num(value, fallback));
}

function clampInt(value, min, max, fallback = min) {
  return Math.round(clamp(num(value, fallback), min, max));
}

function hueClass(value) {
  let hash = 0;
  const text = String(value || "watchlog");
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 997;
  }
  return `hue-${hash % 12}`;
}

function yearOfTitle(title) {
  return title.year || "—";
}

function typeLabel(type) {
  return t(`type.${type}`);
}

function statusLabel(status) {
  return t(`status.${status}`);
}

function localizedTitleField(title, field) {
  if (!title) return "";
  const lang = getI18n().lang;
  const map = title[`${field}I18n`];
  if (map && typeof map === "object") {
    const v = map[lang] || map.en;
    if (typeof v === "string" && v.trim()) return v;
  }
  return String(title[field] || "");
}

function tTitle(title) {
  return localizedTitleField(title, "title") || t("common.unknown");
}

function platformLabel(title) {
  return title.platform || t("card.noPlatform");
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${formatNumber(value)} B`;
  if (value < 1024 * 1024) return `${formatDecimal(value / 1024, 1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${formatDecimal(value / (1024 * 1024), 1)} MB`;
  return `${formatDecimal(value / (1024 * 1024 * 1024), 2)} GB`;
}

function currentYear() {
  return new Date().getFullYear();
}

function isStandalone() {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  } catch {
    return false;
  }
}

function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

function wirePosterImages(root = document) {
  $$("img[data-poster]", root).forEach((image) => {
    const holder = image.closest(".poster, .result-poster, .poster-preview");
    const mark = () => {
      if (holder) holder.classList.add("has-image");
    };
    const fail = () => {
      const fallback = image.dataset.fallbackPoster;
      if (fallback && !image.dataset.fallbackUsed) {
        image.dataset.fallbackUsed = "1";
        image.src = fallback;
        return;
      }
      image.remove();
      if (holder) holder.classList.remove("has-image");
    };
    if (image.complete) {
      if (image.naturalWidth > 0) mark();
      else fail();
    } else {
      image.addEventListener("load", mark, { once: true });
      image.addEventListener("error", fail);
    }
  });
}

/* --------------------------------------------------------------------------
   Progress maths
   -------------------------------------------------------------------------- */

function totalEpisodes(title) {
  if (title.type === "movie") return 0;
  if (Array.isArray(title.seasons) && title.seasons.length) {
    return title.seasons.reduce((sum, count) => sum + (Number(count) || 0), 0);
  }
  return Number(title.totalEpisodes) || 0;
}

function currentGlobalEpisode(title) {
  if (title.type === "movie") return 0;
  if (Array.isArray(title.seasons) && title.seasons.length) {
    const seasonIndex = clampInt(title.season, 1, title.seasons.length, 1);
    let sum = 0;
    for (let index = 0; index < seasonIndex - 1; index += 1) sum += Number(title.seasons[index]) || 0;
    return sum + Math.max(1, Number(title.episode) || 1);
  }
  return Math.max(1, Number(title.episode) || 1);
}

function positionForGlobal(title, global) {
  const total = totalEpisodes(title);
  const safe = clampInt(global, 1, Math.max(1, total), 1);
  if (Array.isArray(title.seasons) && title.seasons.length) {
    let remaining = safe;
    for (let index = 0; index < title.seasons.length; index += 1) {
      const count = Number(title.seasons[index]) || 0;
      if (remaining <= count) return { season: index + 1, episode: remaining };
      remaining -= count;
    }
    return { season: title.seasons.length, episode: Number(title.seasons[title.seasons.length - 1]) || 1 };
  }
  return { season: 1, episode: safe };
}

function watchedEpisodes(title) {
  if (title.type === "movie") {
    if (title.status === "completed") return 1;
    if (title.status === "planned") return 0;
    if (!title.runtime) return 0;
    return clamp(num(title.minute) / title.runtime, 0, 1);
  }
  const total = totalEpisodes(title);
  if (title.status === "completed") return total;
  if (title.status === "planned") return 0;
  const global = currentGlobalEpisode(title);
  const runtime = Number(title.episodeRuntime) || 24;
  const partial = clamp(num(title.minute) / runtime, 0, 0.999);
  const watched = Math.max(0, global - 1) + partial;
  return clamp(watched, 0, total || watched);
}

function progressRatio(title) {
  if (title.type === "movie") {
    if (title.status === "completed") return 1;
    if (title.status === "planned") return 0;
    if (!title.runtime) return 0;
    return clamp(num(title.minute) / title.runtime, 0, 1);
  }
  const total = totalEpisodes(title);
  if (!total) return 0;
  return clamp(watchedEpisodes(title) / total, 0, 1);
}

function episodeMinutes(title) {
  const runtime = Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45);
  return watchedEpisodes(title) * runtime;
}

function titleMinutes(title) {
  if (title.type === "movie") {
    if (title.status === "completed") return Number(title.runtime) || 0;
    return Math.min(num(title.minute), Number(title.runtime) || num(title.minute));
  }
  return episodeMinutes(title);
}

function fillerCount(title) {
  if (!Array.isArray(title.filler)) return 0;
  return title.filler.reduce((sum, range) => sum + Math.max(0, range.to - range.from + 1), 0);
}

function mergeFillerRanges(...sources) {
  const ranges = [];
  for (const source of sources) {
    for (const entry of parseFillerRanges(source)) {
      const last = ranges[ranges.length - 1];
      if (last && entry.from <= last.to + 1) last.to = Math.max(last.to, entry.to);
      else ranges.push({ from: entry.from, to: entry.to });
    }
  }
  return ranges.sort((a, b) => a.from - b.from);
}

function fillerRangeCount(ranges) {
  return (Array.isArray(ranges) ? ranges : []).reduce(
    (sum, range) => sum + Math.max(0, Number(range.to) - Number(range.from) + 1),
    0,
  );
}

function isFillerEpisode(title, global) {
  if (!Array.isArray(title.filler)) return false;
  return title.filler.some((range) => global >= range.from && global <= range.to);
}

function nextCanonEpisode(title, fromGlobal) {
  const total = totalEpisodes(title);
  if (!total) return null;
  for (let episode = Math.max(1, fromGlobal); episode <= total; episode += 1) {
    if (!isFillerEpisode(title, episode)) return episode;
  }
  return null;
}

function skippedFillerCount(title) {
  if (!title || title.type === "movie" || !Array.isArray(title.filler)) return 0;
  const cur = Math.floor(currentGlobalEpisode(title));
  let skipped = 0;
  for (const r of title.filler) {
    if (r && r.status === "skipped") {
      const end = Math.min(Number(r.to) || 0, cur);
      const start = Math.max(1, Number(r.from) || 1);
      if (end >= start) skipped += end - start + 1;
    }
  }
  return skipped;
}

function canonStats(title) {
  const total = totalEpisodes(title);
  const fillerTotal = Math.min(fillerCount(title), total);
  const canonTotal = Math.max(0, total - fillerTotal);
  const completed = Math.min(total, Math.floor(watchedEpisodes(title)));
  let watchedCanon = 0;
  for (let episode = 1; episode <= completed; episode += 1) {
    if (!isFillerEpisode(title, episode)) watchedCanon += 1;
  }
  const percent = canonTotal > 0 ? (watchedCanon / canonTotal) * 100 : 0;
  return { total, fillerTotal, canonTotal, completed, watchedCanon, fillerWatched: completed - watchedCanon, percent };
}

function maxEpisodeRuntime(titles) {
  return titles.reduce((max, title) => Math.max(max, Number(title.episodeRuntime) || 0), 0);
}

/* --------------------------------------------------------------------------
   i18n / theme / header
   -------------------------------------------------------------------------- */

function applyHeaderLanguageOptions() {
  if (!els.lang) return;
  const current = state.settings.lang || "auto";
  const options = [`<option value="auto">${esc(t("settings.auto"))}</option>`];
  for (const code of SUPPORTED_LANGUAGES) {
    options.push(`<option value="${code}">${esc(LANGUAGE_META[code].native)}</option>`);
  }
  els.lang.innerHTML = options.join("");
  els.lang.value = SUPPORTED_LANGUAGES.includes(current) ? current : "auto";
}

function applyDocumentLanguage() {
  const info = getI18n();
  document.documentElement.lang = info.lang;
  document.title = `WatchLog — ${t("app.tagline")}`;
  const description = $('meta[name="description"]');
  if (description) description.setAttribute("content", t("settings.aboutText"));
}

function applyLanguage(lang, announce = false) {
  const next = SUPPORTED_LANGUAGES.includes(lang) ? lang : "auto";
  state.settings.lang = next;
  const info = setI18nLocale(next, next === "auto" ? null : LANGUAGE_META[next].locale);
  state.settings.locale = next === "auto" ? null : info.locale;
  applyDocumentLanguage();
  applyHeaderLanguageOptions();
  syncStaticLabels();
  renderTabs();
  renderView();
  if (announce) toast(t("toast.languageChanged"));
  persist();
  if (!els.modal.hidden && els.modal.dataset.kind === "settings") renderSettingsModal();
}

function applyTheme(theme, announce = false) {
  const next = THEMES.includes(theme) ? theme : "crimson";
  state.settings.theme = next;
  document.documentElement.dataset.theme = next;
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLORS[next] || "#0a0c10");
  if (announce) {
    toast(t("toast.themeChanged"));
    persist();
  }
  if (!els.modal.hidden && els.modal.dataset.kind === "settings") renderSettingsModal();
}

function cycleTheme() {
  const index = THEMES.indexOf(state.settings.theme);
  applyTheme(THEMES[(index + 1) % THEMES.length], true);
}

function syncStaticLabels() {
  $$("[data-i18n]").forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  $$("[data-i18n-aria]").forEach((element) => {
    element.setAttribute("aria-label", t(element.dataset.i18nAria));
  });
}

function viewCount(view) {
  if (view === "catalog") return state.titles.length;
  if (view === "watching") return state.titles.filter((title) => title.status === "watching").length;
  if (view === "watchlist") {
    return state.titles.filter((title) => ["planned", "paused", "dropped"].includes(title.status)).length;
  }
  return 0;
}

function renderTabs() {
  if (!els.tabs) return;
  const tabs = [
    { id: "catalog", icon: "grid", count: viewCount("catalog") },
    { id: "watching", icon: "play", count: viewCount("watching") },
    { id: "watchlist", icon: "bookmark", count: viewCount("watchlist") },
    { id: "analytics", icon: "chart", count: 0 },
  ];
  els.tabs.innerHTML = tabs
    .map((tab) => {
      const active = ui.view === tab.id;
      const label = t(`nav.${tab.id}`);
      return `<button class="tab${active ? " is-active" : ""}" type="button" role="tab" aria-selected="${active}" data-action="tab" data-value="${tab.id}">
        ${icon(tab.icon)}
        <span>${esc(label)}</span>
        ${tab.id !== "analytics" ? `<span class="tab-count">${formatNumber(tab.count)}</span>` : ""}
      </button>`;
    })
    .join("");
}

function renderDemoBanner() {
  if (!els.banner) return;
  const show = Boolean(state.settings.demo && state.titles.some((title) => title.demo));
  els.banner.hidden = !show;
}

function updateOfflineChip() {
  if (!els.offlineChip) return;
  els.offlineChip.hidden = isOnline();
}

/* --------------------------------------------------------------------------
   Views
   -------------------------------------------------------------------------- */

function emptyState({ iconName, title, text, actions = "" }) {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName)}</div>
    <h2>${esc(title)}</h2>
    <p>${esc(text)}</p>
    <div class="empty-actions">${actions}</div>
  </div>`;
}

function viewHead(eyebrow, title, subtitle, stamp = "") {
  return `<div class="view-head">
    <div>
      <p class="eyebrow">${esc(eyebrow)}</p>
      <h1>${esc(title)}</h1>
      <p class="view-subtitle">${esc(subtitle)}</p>
    </div>
    ${stamp}
  </div>`;
}

function stamp(text, iconName = "calendar") {
  return `<span class="view-stamp">${icon(iconName)}${esc(text)}</span>`;
}

function renderView() {
  if (!ready) {
    els.view.innerHTML = `<div class="empty-state"><div class="spinner"></div><p>${esc(t("common.loading"))}</p></div>`;
    return;
  }
  renderDemoBanner();
  renderTabs();
  if (ui.view === "catalog") renderCatalog();
  else if (ui.view === "watching") renderWatching();
  else if (ui.view === "watchlist") renderWatchlist();
  else renderAnalytics();
  wirePosterImages(els.view);
}

function sortedTitles(titles, mode) {
  const locale = getI18n().locale;
  return titles.slice().sort((a, b) => {
    if (mode === "title") return a.title.localeCompare(b.title, locale);
    if (mode === "rating") return (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title, locale);
    if (mode === "progress") return progressRatio(b) - progressRatio(a);
    if (mode === "year") return (b.year || 0) - (a.year || 0);
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
}

function platformOptions(titles) {
  const values = new Set();
  titles.forEach((title) => {
    if (title.platform) values.add(title.platform);
    (title.platforms || []).forEach((platform) => values.add(platform));
  });
  return Array.from(values).filter(Boolean).sort((a, b) => a.localeCompare(b, getI18n().locale));
}

function genreOptions(titles) {
  const values = new Set();
  titles.forEach((title) => (title.genres || []).forEach((genre) => values.add(genre)));
  return Array.from(values)
    .filter(Boolean)
    .sort((a, b) => translateGenre(a).localeCompare(translateGenre(b), getI18n().locale));
}

function selectOptions(entries, current, allLabel) {
  return [
    `<option value="all"${current === "all" ? " selected" : ""}>${esc(allLabel)}</option>`,
    ...entries.map((entry) => {
      const [value, label] = Array.isArray(entry) ? entry : [entry, entry];
      return `<option value="${esc(value)}"${current === value ? " selected" : ""}>${esc(label)}</option>`;
    }),
  ].join("");
}

function renderCatalog() {
  const titles = state.titles;
  if (!titles.length) {
    els.view.innerHTML =
      viewHead(t("catalog.title"), t("catalog.title"), t("catalog.subtitle"), stamp(t("app.version"), "sparkles")) +
      emptyState({
        iconName: "film",
        title: t("catalog.empty"),
        text: t("catalog.emptyHint"),
        actions: `<button class="btn btn-primary" type="button" data-action="new">${icon("plus")}${esc(t("action.new"))}</button>
          <button class="btn" type="button" data-action="loadDemo">${icon("sparkles")}${esc(t("action.loadDemo"))}</button>`,
      });
    return;
  }

  const platforms = platformOptions(titles);
  const genres = genreOptions(titles);
  const sortOptions = [
    ["recent", "sort.recent"],
    ["title", "sort.title"],
    ["rating", "sort.rating"],
    ["progress", "sort.progress"],
    ["year", "sort.year"],
  ];

  els.view.innerHTML =
    viewHead(t("app.tagline"), t("catalog.title"), t("catalog.subtitle"), stamp(`${formatNumber(titles.length)} ${t("catalog.results")}`, "database")) +
    `<section class="filter-panel" aria-label="${esc(t("catalog.filters"))}">
      <div class="filter-grid">
        <label class="field field-wide">
          <span>${esc(t("a11y.search"))}</span>
          <span class="input-with-icon">${icon("search")}<input type="search" autocomplete="off" data-filter="q" value="${esc(ui.filters.q)}" placeholder="${esc(t("catalog.searchPlaceholder"))}" aria-label="${esc(t("a11y.search"))}"></span>
        </label>
        <label class="field">
          <span>${esc(t("filter.type"))}</span>
          <select data-filter="type">
            ${selectOptions(["series", "movie", "anime"].map((type) => [type, typeLabel(type)]), ui.filters.type, t("type.all"))}
          </select>
        </label>
        <label class="field">
          <span>${esc(t("filter.status"))}</span>
          <select data-filter="status">
            ${selectOptions(STATUSES.map((status) => [status, statusLabel(status)]), ui.filters.status, t("status.all"))}
          </select>
        </label>
        <label class="field">
          <span>${esc(t("filter.platform"))}</span>
          <select data-filter="platform">
            ${selectOptions(platforms, ui.filters.platform, t("common.all"))}
          </select>
        </label>
        <label class="field">
          <span>${esc(t("filter.genre"))}</span>
          <select data-filter="genre">
            ${selectOptions(genres.map((g) => [g, translateGenre(g)]), ui.filters.genre, t("common.all"))}
          </select>
        </label>
        <label class="field">
          <span>${esc(t("sort.label"))}</span>
          <select data-filter="sort">
            ${sortOptions
              .map(
                ([value, key]) =>
                  `<option value="${value}"${ui.sort === value ? " selected" : ""}>${esc(t(key))}</option>`,
              )
              .join("")}
          </select>
        </label>
        <div class="filter-actions">
          <span class="filter-count" id="filterCount"></span>
          <button class="btn btn-sm btn-ghost" type="button" data-action="clearFilters">${icon("refresh")}${esc(t("action.clearFilters"))}</button>
        </div>
      </div>
    </section>
    <div id="catalogResults"></div>`;
  renderCatalogResults();
}

function filteredTitles() {
  const needle = ui.filters.q.trim().toLowerCase();
  return sortedTitles(
    state.titles.filter((title) => {
      if (ui.filters.type !== "all" && title.type !== ui.filters.type) return false;
      if (ui.filters.status !== "all" && title.status !== ui.filters.status) return false;
      if (ui.filters.platform !== "all" && title.platform !== ui.filters.platform) return false;
      if (ui.filters.genre !== "all" && !(title.genres || []).includes(ui.filters.genre)) return false;
      if (!needle) return true;
      const haystack = [
        title.title,
        title.platform,
        title.overview,
        title.notes,
        ...(title.genres || []),
        ...(title.platforms || []),
        String(title.year || ""),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    }),
    ui.sort,
  );
}

function renderCatalogResults() {
  const container = $("#catalogResults");
  if (!container) return;
  const titles = filteredTitles();
  const count = $("#filterCount");
  if (count) count.textContent = `${formatNumber(titles.length)} ${t("catalog.results")}`;

  if (!titles.length) {
    container.innerHTML = emptyState({
      iconName: "search",
      title: t("catalog.filtered"),
      text: t("catalog.emptyHint"),
      actions: `<button class="btn" type="button" data-action="clearFilters">${icon("refresh")}${esc(t("action.clearFilters"))}</button>`,
    });
    return;
  }
  container.innerHTML = `<div class="cards-grid">${titles.map(renderCard).join("")}</div>`;
  wirePosterImages(container);
}

function renderWatching() {
  const titles = sortedTitles(
    state.titles.filter((title) => title.status === "watching"),
    "recent",
  );
  els.view.innerHTML =
    viewHead(t("app.tagline"), t("watching.title"), t("watching.subtitle"), stamp(`${formatNumber(titles.length)} ${t("catalog.results")}`, "play")) +
    (titles.length
      ? `<div class="cards-grid">${titles.map(renderCard).join("")}</div>`
      : emptyState({
          iconName: "play",
          title: t("watching.empty"),
          text: t("watching.emptyHint"),
          actions: `<button class="btn btn-primary" type="button" data-action="new">${icon("plus")}${esc(t("action.new"))}</button>
            <button class="btn" type="button" data-action="tab" data-value="watchlist">${icon("bookmark")}${esc(t("nav.watchlist"))}</button>`,
        }));
}

function renderWatchlist() {
  const titles = sortedTitles(
    state.titles.filter((title) => ["planned", "paused", "dropped"].includes(title.status)),
    "recent",
  );
  const planned = titles.filter((title) => title.status === "planned").length;
  els.view.innerHTML =
    viewHead(
      t("app.tagline"),
      t("watchlist.title"),
      t("watchlist.subtitle"),
      stamp(`${formatNumber(planned)} ${t("status.planned")}`, "bookmark"),
    ) +
    (titles.length
      ? `<div class="cards-grid">${titles.map(renderCard).join("")}</div>`
      : emptyState({
          iconName: "bookmark",
          title: t("watchlist.empty"),
          text: t("watchlist.emptyHint"),
          actions: `<button class="btn btn-primary" type="button" data-action="new">${icon("plus")}${esc(t("action.new"))}</button>`,
        }));
}

/* --------------------------------------------------------------------------
   Cards
   -------------------------------------------------------------------------- */

function posterMarkup(title) {
  const name = localizedTitleField(title, "title") || t("common.unknown");
  const initial = esc(name.trim().charAt(0).toUpperCase() || "W");
  const fallback = title.posterFallback ? ` data-fallback-poster="${esc(title.posterFallback)}"` : "";
  return `<div class="poster ${hueClass(title.title)}">
    <div class="poster-fallback"><b>${initial}</b><span>${esc(name)}</span></div>
    ${title.poster ? `<img data-poster${fallback} src="${esc(title.poster)}" alt="${esc(t("a11y.poster", { title: name }))}" loading="lazy" decoding="async">` : ""}
    <span class="status-badge status-${title.status} poster-status">${esc(statusLabel(title.status))}</span>
    ${title.type !== "movie" && title.status === "watching" && title.filler && title.filler.length && isFillerEpisode(title, currentGlobalEpisode(title)) ? `<span class="poster-filler">${esc(t("filler.badge"))}</span>` : ""}
  </div>`;
}

function movieProgressMarkup(title) {
  const runtime = Number(title.runtime) || 0;
  const minute = title.status === "completed" ? runtime : title.status === "planned" ? 0 : Math.min(Number(title.minute) || 0, runtime || 0);
  const percent = runtime ? (minute / runtime) * 100 : title.status === "completed" ? 100 : 0;
  return `<div class="progress-block">
    <div class="progress-top">
      <strong>${esc(t("card.minute", { minute: formatNumber(minute), runtime: formatNumber(runtime) }))}</strong>
      <span>${formatDecimal(percent, 0)}%</span>
    </div>
    <progress value="${minute}" max="${runtime || 1}" aria-label="${esc(t("card.progress"))}"></progress>
    <div class="progress-sub">
      <span>${esc(t("card.progress"))}</span>
      <strong>${esc(t("card.runtime"))}: ${formatMinutes(runtime)}</strong>
    </div>
  </div>`;
}

function episodeProgressMarkup(title) {
  const total = totalEpisodes(title);
  const watched = watchedEpisodes(title);
  const percent = total ? (watched / total) * 100 : 0;
  const position = title.status === "planned" ? { season: 1, episode: 0 } : { season: title.season, episode: title.episode };
  const canon = canonStats(title);
  const hasFiller = title.filler && title.filler.length > 0;
  const runtime = Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45);
  const minute = title.status === "planned" ? 0 : clamp(num(title.minute), 0, runtime);
  return `<div class="progress-block">
    <div class="progress-top">
      <strong>${esc(t("card.seasonEpisode", { season: String(position.season).padStart(2, "0"), episode: String(position.episode).padStart(2, "0") }))}</strong>
      <span>${formatDecimal(percent, 0)}%</span>
    </div>
    <progress value="${Math.max(0, watched)}" max="${total || 1}" aria-label="${esc(t("card.progress"))}"></progress>
    <div class="progress-sub">
      <span>${esc(t("card.episodesWatched", { count: formatNumber(Math.floor(watched)) }))} / ${formatNumber(total)}</span>
      ${minute > 0 ? `<span>${esc(t("card.minute", { minute: formatNumber(minute), runtime: formatNumber(runtime) }))}</span>` : ""}
      <strong>${esc(t("card.remaining", { count: formatNumber(Math.max(0, total - Math.floor(watched))) }))}</strong>
    </div>
    ${hasFiller ? `<div class="canon-meter">${icon("sparkles")}<span>${esc(t("card.canonPercent", { percent: formatDecimal(canon.percent, 0) }))}</span><strong>${esc(skippedFillerCount(title) > 0 ? t("card.fillerSummary", { watched: formatNumber(Math.max(0, canon.fillerWatched - skippedFillerCount(title))), skipped: formatNumber(skippedFillerCount(title)) }) : t("card.fillerSkipped", { count: formatNumber(canon.fillerWatched) }))}</strong></div>` : ""}
  </div>`;
}

function cardActions(title) {
  const id = esc(title.id);
  const buttons = [];
  if (title.type === "movie") {
    if (title.status === "watching") {
      buttons.push(
        `<button class="btn btn-primary btn-sm" type="button" data-action="minute" data-value="10" data-id="${id}">${icon("plus")}${esc(t("card.addTenMinutes"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="minute" data-value="1" data-id="${id}">${icon("plus")}${esc(t("card.addOneMinute"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="quickAdjust" data-id="${id}">${icon("clock")}${esc(t("card.quickAdjust"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="status" data-value="completed" data-id="${id}">${icon("check")}${esc(t("card.markComplete"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
      );
    } else if (title.status === "completed") {
      buttons.push(
        `<button class="btn btn-sm" type="button" data-action="rewatch" data-id="${id}">${icon("refresh")}${esc(t("card.rewatch"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
      );
    } else {
      buttons.push(
        `<button class="btn btn-primary btn-sm" type="button" data-action="status" data-value="watching" data-id="${id}">${icon("play")}${esc(t("card.start"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
      );
    }
    return buttons.join("");
  }

  if (title.status === "watching" || title.status === "paused") {
    if (title.status === "watching") {
      const global = currentGlobalEpisode(title);
      if (title.filler && title.filler.length && isFillerEpisode(title, global)) {
        buttons.push(
          `<button class="btn btn-skip" type="button" data-action="skipFiller" data-id="${id}">${icon("skip")}${esc(t("filler.skip"))}</button>`,
        );
      }
      buttons.push(
        `<button class="btn btn-primary btn-episode" type="button" data-action="addEpisode" data-id="${id}">${icon("plus")}${esc(t("card.addEpisode"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="quickAdjust" data-id="${id}">${icon("clock")}${esc(t("card.quickAdjust"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="status" data-value="paused" data-id="${id}">${icon("clock")}${esc(t("card.pause"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
      );
    } else {
      buttons.push(
        `<button class="btn btn-primary btn-episode" type="button" data-action="status" data-value="watching" data-id="${id}">${icon("play")}${esc(t("card.resume"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
        `<button class="btn btn-sm" type="button" data-action="status" data-value="dropped" data-id="${id}">${icon("close")}${esc(t("card.drop"))}</button>`,
      );
    }
  } else if (title.status === "planned") {
    buttons.push(
      `<button class="btn btn-primary btn-episode" type="button" data-action="status" data-value="watching" data-id="${id}">${icon("play")}${esc(t("card.start"))}</button>`,
      `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
      `<button class="btn btn-sm" type="button" data-action="status" data-value="dropped" data-id="${id}">${icon("close")}${esc(t("card.drop"))}</button>`,
    );
  } else if (title.status === "dropped") {
    buttons.push(
      `<button class="btn btn-primary btn-episode" type="button" data-action="status" data-value="watching" data-id="${id}">${icon("refresh")}${esc(t("card.restore"))}</button>`,
      `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
    );
  } else {
    buttons.push(
      `<button class="btn btn-primary btn-episode" type="button" data-action="rewatch" data-id="${id}">${icon("refresh")}${esc(t("card.rewatch"))}</button>`,
      `<button class="btn btn-sm" type="button" data-action="edit" data-id="${id}">${icon("pen")}${esc(t("card.edit"))}</button>`,
    );
  }
  if (title.type === "anime") {
    buttons.push(
      `<button class="btn btn-sm btn-ghost" type="button" data-action="importFiller" data-id="${id}">${icon("sparkles")}${esc(t("filler.import"))}</button>`,
    );
  }
  return buttons.join("");
}

function renderCard(title) {
  const rewatch = Math.max(0, Number(title.rewatchCount) || 0);
  const meta = [
    `<span class="tag tag-accent">${esc(typeLabel(title.type))}</span>`,
    title.year ? `<span class="tag">${esc(String(title.year))}</span>` : "",
    `<span class="tag">${icon("tv")}${esc(platformLabel(title))}</span>`,
    title.type !== "movie"
      ? `<button class="tag tag-info tag-button" type="button" data-action="catalogStructure" data-id="${esc(title.id)}" title="${esc(t("form.catalogStructure"))}">${icon("grid")}${esc(t(structureLabelKey(title.catalogStructure)))}</button>`
      : "",
    ...(title.genres || []).slice(0, 2).map((genre) => `<span class="tag">${esc(translateGenre(genre))}</span>`),
    rewatch > 0 ? `<span class="tag tag-accent">↻ ${esc(formatNumber(rewatch))}×</span>` : "",
  ]
    .filter(Boolean)
    .join("");
  const rating = title.rating
    ? `<span class="card-rating">${icon("star", "icon-fill")}${formatDecimal(title.rating, 0)}</span>`
    : "";
  return `<article class="title-card" data-title-id="${esc(title.id)}">
    ${posterMarkup(title)}
    <div class="card-body">
      <div class="card-top">
        <div class="card-heading">
          <h3 class="card-title">${esc(localizedTitleField(title, "title") || title.title)}</h3>
          <div class="card-meta">${meta}</div>
        </div>
        ${rating}
      </div>
      ${title.type === "movie" ? movieProgressMarkup(title) : episodeProgressMarkup(title)}
      ${localizedTitleField(title, "notes") ? `<p class="card-note">${esc(localizedTitleField(title, "notes"))}</p>` : ""}
      <div class="card-actions">${cardActions(title)}</div>
    </div>
  </article>`;
}

/* --------------------------------------------------------------------------
   Analytics
   -------------------------------------------------------------------------- */

function activityTotals(title) {
  const map = title && title.activityByYear && typeof title.activityByYear === "object" ? title.activityByYear : {};
  let minutes = 0;
  let episodes = 0;
  for (const entry of Object.values(map)) {
    minutes += Math.max(0, Number(entry?.minutes) || 0);
    episodes += Math.max(0, Number(entry?.episodes) || 0);
  }
  return { minutes, episodes };
}

function totalTitleMinutes(title) {
  const runtime = Number(title?.episodeRuntime) || (title?.type === "anime" ? 24 : 45);
  const skippedMins = title?.type === "movie" ? 0 : skippedFillerCount(title) * runtime;
  return Math.max(0, titleMinutes(title) - skippedMins + (activityTotals(title).minutes || 0));
}

function totalTitleEpisodes(title) {
  if (!title || title.type === "movie") return 0;
  return Math.max(0, Math.floor(watchedEpisodes(title)) - skippedFillerCount(title) + (activityTotals(title).episodes || 0));
}

function analyticsData() {
  const totals = { minutes: 0, episodes: 0, movies: 0, titles: state.titles.length, rewatches: 0 };
  const byType = { series: 0, movie: 0, anime: 0 };
  const platforms = new Map();
  const genres = new Map();
  const year = String(currentYear());
  const yearly = { minutes: 0, episodes: 0 };

  for (const title of state.titles) {
    const minutes = totalTitleMinutes(title);
    totals.minutes += minutes;
    totals.rewatches += Math.max(0, Number(title.rewatchCount) || 0);
    byType[title.type] = (byType[title.type] || 0) + minutes;
    if (title.type === "movie") {
      if (title.status === "completed") totals.movies += 1;
    } else {
      totals.episodes += totalTitleEpisodes(title);
    }
    const platform = platformLabel(title);
    platforms.set(platform, (platforms.get(platform) || 0) + minutes);
    for (const genre of title.genres || []) {
      genres.set(genre, (genres.get(genre) || 0) + minutes);
    }
    const y = title.activityByYear && title.activityByYear[year];
    if (y) {
      yearly.minutes += Math.max(0, Number(y.minutes) || 0);
      yearly.episodes += Math.max(0, Number(y.episodes) || 0);
    }
    // Include current-year progress that hasn't been moved into activityByYear yet only when it was watched this year.
    // (activityByYear records deltas as they happen; current position is ongoing.)
    const updatedYear = String((title.lastWatchedAt || title.updatedAt || "")).slice(0, 4);
    if (updatedYear === year) {
      // current position minutes are already in totals; yearly should include current position delta not yet recorded.
      // To avoid double-counting we rely on activityByYear for completed deltas and also count ongoing current-position
      // only if no activity was recorded but there is progress updated this year.
      if (!y && title.status === "watching") {
        yearly.minutes += totalTitleMinutes(title);
        yearly.episodes += title.type === "movie" ? 0 : totalTitleEpisodes(title);
      }
    }
  }

  const topPlatforms = [...platforms.entries()]
    .filter(([, minutes]) => minutes > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const topGenres = [...genres.entries()]
    .filter(([, minutes]) => minutes > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, minutes]) => [translateGenre(name), minutes]);
  const topRated = state.titles
    .filter((title) => title.rating > 0)
    .sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title, getI18n().locale))
    .slice(0, 5);

  return { totals, byType, topPlatforms, topGenres, topRated, yearly };
}

function chartRows(entries, iconName, emptyText) {
  if (!entries.length) return `<p class="muted-empty">${esc(emptyText)}</p>`;
  const max = Math.max(...entries.map(([, value]) => value), 1);
  return `<div class="chart-list">${entries
    .map(
      ([label, value]) => `<div class="chart-row">
        <span class="chart-label">${icon(iconName)}${esc(label)}</span>
        <progress value="${Math.round(value)}" max="${Math.round(max)}"></progress>
        <span class="chart-value">${formatMinutes(value)}</span>
      </div>`,
    )
    .join("")}</div>`;
}

function renderAnalytics() {
  const data = analyticsData();
  const hours = data.totals.minutes / 60;
  const days = hours / 24;
  const typeEntries = Object.entries(data.byType)
    .filter(([, minutes]) => minutes > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, minutes]) => [typeLabel(type), minutes]);

  const kpis = [
    { iconName: "clock", value: formatDecimal(hours, 1), label: t("analytics.hours") },
    { iconName: "calendar", value: formatDecimal(days, 1), label: t("analytics.days") },
    { iconName: "play", value: formatNumber(data.totals.episodes), label: t("analytics.episodes") },
    { iconName: "film", value: formatNumber(data.totals.titles), label: t("analytics.titles") },
  ];
  const yearlyKpis = [
    { iconName: "calendar", value: formatDecimal((data.yearly.minutes || 0) / 60, 1), label: t("analytics.yearlyMinutes") },
    { iconName: "play", value: formatNumber(data.yearly.episodes || 0), label: t("analytics.yearlyEpisodes") },
  ];

  const topRated = data.topRated.length
    ? `<div class="rank-list">${data.topRated
        .map(
          (title, index) => `<div class="rank-item">
            <span class="rank-index">${formatNumber(index + 1)}</span>
            <span class="rank-copy"><strong>${esc(title.title)}</strong><span>${esc(typeLabel(title.type))} · ${esc(platformLabel(title))}</span></span>
            <span class="rank-score">${icon("star", "icon-fill")}${formatDecimal(title.rating, 0)}</span>
          </div>`,
        )
        .join("")}</div>`
    : `<p class="muted-empty">${esc(t("analytics.noData"))}</p>`;

  els.view.innerHTML =
    viewHead(t("app.tagline"), t("analytics.title"), t("analytics.subtitle"), stamp(String(currentYear()), "calendar")) +
    `<section class="analytics-hero">
      <div class="hero-copy">
        <p class="eyebrow">${esc(t("analytics.allTime"))}</p>
        <h2>${esc(t("analytics.heroLabel"))}</h2>
        <p>${esc(t("analytics.heroHint"))}</p>
      </div>
      <div class="hero-number"><strong>${formatDecimal(hours, 1)}</strong><span>${esc(t("analytics.hours"))}</span></div>
    </section>
    <div class="kpi-grid">${kpis
      .map(
        (kpi) => `<div class="kpi">
          <span class="kpi-icon">${icon(kpi.iconName)}</span>
          <span class="kpi-copy"><strong>${esc(kpi.value)}</strong><span>${esc(kpi.label)}</span></span>
        </div>`,
      )
      .join("")}</div>
    <section class="panel" style="margin-bottom:1rem;">
      <div class="panel-head"><h3>${icon("calendar")}${esc(t("analytics.yearlySummary"))} ${esc(String(currentYear()))}</h3><span class="tag">${esc(t("analytics.thisYear"))}</span></div>
      <div class="kpi-grid">${yearlyKpis.map((kpi) => `<div class="kpi"><span class="kpi-icon">${icon(kpi.iconName)}</span><span class="kpi-copy"><strong>${esc(kpi.value)}</strong><span>${esc(kpi.label)}</span></span></div>`).join("")}</div>
    </section>
    <div class="analytics-grid">
      <section class="panel">
        <div class="panel-head"><h3>${icon("film")}${esc(t("analytics.byType"))}</h3><span class="tag">${esc(t("analytics.allTime"))}</span></div>
        ${chartRows(typeEntries, "film", t("analytics.noData"))}
      </section>
      <section class="panel">
        <div class="panel-head"><h3>${icon("tv")}${esc(t("analytics.byPlatform"))}</h3><span class="tag">${esc(t("analytics.allTime"))}</span></div>
        ${chartRows(data.topPlatforms, "tv", t("analytics.noData"))}
      </section>
      <section class="panel">
        <div class="panel-head"><h3>${icon("sparkles")}${esc(t("analytics.favoriteGenres"))}</h3><span class="tag">${esc(t("analytics.allTime"))}</span></div>
        ${chartRows(data.topGenres, "sparkles", t("analytics.noData"))}
      </section>
      <section class="panel">
        <div class="panel-head"><h3>${icon("star")}${esc(t("analytics.topRated"))}</h3><span class="tag">${esc(t("card.rating"))}</span></div>
        ${topRated}
      </section>
    </div>
    <section class="report-panel">
      <div class="report-copy">
        <h3>${icon("download")}${esc(t("analytics.report"))}</h3>
        <p>${esc(t("analytics.reportHint"))}</p>
      </div>
      <div class="report-actions">
        <button class="btn btn-primary" type="button" data-action="generateReport">${icon("chart")}${esc(t("analytics.generateReport"))}</button>
      </div>
    </section>`;
}

/* --------------------------------------------------------------------------
   Modal / toast / confirm
   -------------------------------------------------------------------------- */

function openModal({ title, eyebrow = "", body, small = false, kind = "generic" }) {
  lastFocused = document.activeElement;
  els.modalCard.classList.toggle("modal-small", small);
  els.modal.dataset.kind = kind;
  els.modalEyebrow.textContent = eyebrow;
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = body;
  els.modal.hidden = false;
  const first = els.modalBody.querySelector("input:not([type=hidden]), select, textarea, button");
  if (first) {
    try {
      first.focus({ preventScroll: true });
    } catch {
      first.focus();
    }
  }
  wirePosterImages(els.modalBody);
}

function closeModal() {
  els.modal.hidden = true;
  els.modal.dataset.kind = "";
  els.modalBody.innerHTML = "";
  confirmHandler = null;
  pendingImportFile = null;
  searchResults = [];
  if (searchAbort) {
    searchAbort.abort();
    searchAbort = null;
  }
  if (lastFocused && typeof lastFocused.focus === "function") {
    try {
      lastFocused.focus({ preventScroll: true });
    } catch {
      /* no-op */
    }
  }
}

function toast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => els.toast.classList.remove("is-visible"), 2800);
}

function openConfirm({ title, message, confirmLabel, danger = false, onConfirm }) {
  confirmHandler = onConfirm;
  openModal({
    kind: "confirm",
    small: true,
    title: title || t("data.confirmTitle"),
    body: `<p class="confirm-message">${esc(message || t("data.confirmMessage"))}</p>
      <div class="modal-actions">
        <button class="btn" type="button" data-action="closeModal">${esc(t("action.cancel"))}</button>
        <button class="btn ${danger ? "btn-danger" : "btn-primary"}" type="button" data-action="confirmAction">${esc(confirmLabel || t("action.confirm"))}</button>
      </div>`,
  });
}

function downloadFile(filename, content, type = "application/json") {
  const blob = new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyText(text, successMessage) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error("clipboard");
    }
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.classList.add("clipboard-proxy");
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (!ok) throw new Error("copy");
    } catch {
      toast(t("toast.copyError"));
      return false;
    }
  }
  toast(successMessage || t("data.copied"));
  return true;
}

/* --------------------------------------------------------------------------
   Persistence helpers
   -------------------------------------------------------------------------- */

function persist() {
  if (!ready) return;
  const snapshot = normalizeState(state);
  snapshot.settings = { ...state.settings };
  snapshot.meta = { ...state.meta };
  state = snapshot;
  saveState(state).then((result) => {
    if (!result.ok) toast(t("toast.storageError"));
  });
}

function fullWatchMinutes(title) {
  if (!title) return 0;
  if (title.type === "movie") return Math.max(0, Number(title.runtime) || 0);
  const total = totalEpisodes(title);
  const runtime = Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45);
  return Math.max(0, total * runtime);
}

function fullWatchEpisodes(title) {
  if (!title || title.type === "movie") return 0;
  return Math.max(0, totalEpisodes(title));
}

function startRewatch(id) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title) return;
  const now = new Date().toISOString();
  // Count the previous completed viewing in totals/yearly stats.
  recordActivity(title, fullWatchMinutes(title), fullWatchEpisodes(title), now);
  title.rewatchCount = Math.max(0, Number(title.rewatchCount) || 0) + 1;
  title.status = "watching";
  title.completedAt = null;
  title.minute = 0;
  if (title.type !== "movie") {
    title.season = 1;
    title.episode = 1;
  }
  title.updatedAt = now;
  persist();
  renderView();
  toast(t("toast.statusChanged", { status: statusLabel("watching") }));
}

function setTitleStatus(id, status) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title) return;
  const previousStatus = title.status;
  const now = new Date().toISOString();
  // Manual mark-complete should credit remaining watch time once.
  if (status === "completed" && previousStatus !== "completed") {
    const remainingMinutes = Math.max(0, fullWatchMinutes(title) - titleMinutes(title));
    const remainingEpisodes = title.type === "movie" ? 0 : Math.max(0, fullWatchEpisodes(title) - Math.floor(watchedEpisodes(title)));
    if (remainingMinutes > 0 || remainingEpisodes > 0) recordActivity(title, remainingMinutes, remainingEpisodes, now);
  }
  title.status = status;
  title.updatedAt = now;
  if (status === "completed") {
    title.completedAt = now;
    if (title.type === "movie") title.minute = Number(title.runtime) || title.minute;
    if (title.type !== "movie") {
      const total = totalEpisodes(title);
      if (total) {
        const position = positionForGlobal(title, total);
        title.season = position.season;
        title.episode = position.episode;
      }
      title.minute = 0;
    }
  } else {
    title.completedAt = null;
    if (status === "watching" && previousStatus === "completed") {
      // Resume from start without counting as rewatch; explicit rewatch uses startRewatch().
      if (title.type === "movie") {
        title.minute = 0;
      } else {
        title.season = 1;
        title.episode = 1;
        title.minute = 0;
      }
    }
  }
  persist();
  renderView();
  toast(t("toast.statusChanged", { status: statusLabel(status) }));
}

function addEpisode(id) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title || title.type === "movie") return;
  const total = totalEpisodes(title);
  const current = currentGlobalEpisode(title);
  const beforeSeason = title.season;
  const next = current + 1;
  const now = new Date().toISOString();
  const runtime = Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45);

  if (total && next > total) {
    recordActivity(title, runtime, 1, now);
    title.status = "completed";
    title.completedAt = now;
    title.minute = 0;
    title.updatedAt = now;
    persist();
    renderView();
    toast(t("toast.completed"));
    return;
  }

  const position = positionForGlobal(title, next);
  recordActivity(title, runtime, 1, now);
  title.season = position.season;
  title.episode = position.episode;
  title.minute = 0;
  title.status = "watching";
  title.completedAt = null;
  title.updatedAt = now;
  persist();
  renderView();
  if (beforeSeason !== title.season) {
    toast(
      t("toast.seasonAdvanced", {
        position: t("card.seasonEpisode", {
          season: String(title.season).padStart(2, "0"),
          episode: String(title.episode).padStart(2, "0"),
        }),
      }),
    );
  } else {
    toast(
      t("toast.episodeAdded", {
        title: title.title,
        position: t("card.seasonEpisode", {
          season: String(title.season).padStart(2, "0"),
          episode: String(title.episode).padStart(2, "0"),
        }),
      }),
    );
  }
}

function addMinutes(id, amount) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title || title.type !== "movie") return;
  const runtime = Number(title.runtime) || 0;
  const before = Number(title.minute) || 0;
  const next = clamp(before + amount, 0, runtime || before + amount);
  const delta = Math.max(0, next - before);
  const now = new Date().toISOString();
  if (delta > 0) recordActivity(title, delta, 0, now);
  title.minute = next;
  title.status = runtime && next >= runtime ? "completed" : "watching";
  title.completedAt = title.status === "completed" ? now : null;
  title.updatedAt = now;
  persist();
  renderView();
  toast(title.status === "completed" ? t("toast.movieCompleted") : t("toast.minutesAdded", { count: formatNumber(amount) }));
}

function skipFiller(id) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title) return;
  const current = currentGlobalEpisode(title);
  const next = nextCanonEpisode(title, current);
  if (!next) {
    toast(t("toast.noMoreEpisodes"));
    return;
  }
  const skipped = next - current;
  if (Array.isArray(title.filler)) {
    title.filler = title.filler.map((r) => (current >= r.from && current <= r.to ? { ...r, status: "skipped" } : r));
  }
  const position = positionForGlobal(title, next);
  title.season = position.season;
  title.episode = position.episode;
  title.minute = 0;
  title.status = "watching";
  title.updatedAt = new Date().toISOString();
  persist();
  renderView();
  toast(t("filler.skippedToast", { count: formatNumber(Math.max(1, skipped)) }));
}

/* --------------------------------------------------------------------------
   Title form
   -------------------------------------------------------------------------- */

function starButtons(value) {
  return Array.from({ length: 10 }, (_, index) => {
    const score = index + 1;
    return `<button class="star-btn${score <= value ? " is-on" : ""}" type="button" data-action="setRating" data-value="${score}" aria-label="${esc(t("a11y.rating", { rating: score }))}" aria-pressed="${score === value}">★</button>`;
  }).join("");
}

function field(label, control, extra = "") {
  return `<label class="field ${extra}"><span>${esc(label)}</span>${control}</label>`;
}

const PLATFORM_CHOICES = [
  "Netflix",
  "Crunchyroll",
  "Max",
  "Disney+",
  "Prime Video",
  "Apple TV+",
  "Stremio / Local",
];

const PLATFORM_CUSTOM_VALUE = "__custom__";

function platformValue(form) {
  const select = form?.elements?.platform;
  const value = select ? String(select.value || "").trim() : "";
  if (value === PLATFORM_CUSTOM_VALUE) {
    return String(form.elements.platformCustom?.value || "").trim();
  }
  return value;
}

function syncPlatformControl(form) {
  const select = form?.elements?.platform;
  const custom = form?.elements?.platformCustom;
  if (!select || !custom) return;
  const isCustom = select.value === PLATFORM_CUSTOM_VALUE;
  custom.hidden = !isCustom;
  if (!isCustom) custom.value = "";
}

function setPlatformControl(form, platform) {
  const select = form?.elements?.platform;
  if (!select) return;
  const value = String(platform || "").trim();
  if (!value) {
    select.value = "";
    syncPlatformControl(form);
    return;
  }
  const known = Array.from(select.options).some((option) => option.value === value);
  if (!known) select.add(new Option(value, value));
  select.value = value;
  syncPlatformControl(form);
}

function platformControl(current) {
  const value = String(current || "").trim();
  const known = PLATFORM_CHOICES.includes(value);
  const options = [
    `<option value="">${esc(t("card.noPlatform"))}</option>`,
    ...PLATFORM_CHOICES.map(
      (platform) => `<option value="${esc(platform)}"${platform === value ? " selected" : ""}>${esc(platform)}</option>`,
    ),
  ];
  if (value && !known) {
    options.push(`<option value="${esc(value)}" selected>${esc(value)}</option>`);
  }
  options.push(`<option value="${PLATFORM_CUSTOM_VALUE}">${esc(t("form.platformOther"))}</option>`);
  return `<select name="platform" data-form-platform>${options.join("")}</select>
    <input type="text" name="platformCustom" data-form-platform-custom value="" placeholder="${esc(t("form.platformCustom"))}" autocomplete="off" hidden>`;
}

function titleForm(title) {
  const isEdit = Boolean(title && title.id);
  const draft = title || {
    title: "",
    type: "series",
    status: "planned",
    platform: "",
    year: "",
    genres: [],
    season: 1,
    episode: 1,
    minute: 0,
    seasons: [],
    totalEpisodes: 0,
    episodeRuntime: 45,
    runtime: 110,
    rating: 0,
    overview: "",
    notes: "",
    poster: "",
    filler: [],
    source: "manual",
  };
  draftFiller = (draft.filler || []).map((range) => ({ ...range, status: range.status === "skipped" ? "skipped" : "watched" }));
  const posterValue = draft.poster || "";
  const posterData = posterValue.startsWith("data:") ? posterValue : "";
  const posterUrl = posterValue.startsWith("data:") ? "" : posterValue;
  const rating = Number(draft.rating) || 0;
  const type = draft.type || "series";
  const status = draft.status || "planned";
  const sequence = Array.isArray(draft.seasons) ? draft.seasons.join(", ") : "";
  const year = draft.year || "";
  const total = draft.totalEpisodes || (Array.isArray(draft.seasons) ? draft.seasons.reduce((sum, value) => sum + value, 0) : 0);
  const structureId = normalizeStructureId(draft.catalogStructure || defaultStructureForPlatform(draft.platform, draft));
  const baseSeasons = baseSeasonsForTitle(draft);
  const customSeasons = sanitizeSeasons(draft.catalogCustomSeasons);
  const activeSeasons = sanitizeSeasons(draft.seasons).length ? sanitizeSeasons(draft.seasons) : seasonsForStructure({ ...draft, baseSeasons }, structureId);
  const structureSelect = structureOptions({ ...draft, baseSeasons })
    .map((option) => `<option value="${option.id}"${option.id === structureId ? " selected" : ""}>${esc(t(option.labelKey))}</option>`)
    .join("");
  const structureSummary = t("catalog.structureSummary", {
    seasons: formatNumber(activeSeasons.length),
    episodes: formatNumber(seasonTotal(activeSeasons) || total || 0),
  });

  const typeOptions = ["series", "movie", "anime"]
    .map((value) => `<option value="${value}"${type === value ? " selected" : ""}>${esc(typeLabel(value))}</option>`)
    .join("");
  const statusOptions = STATUSES.map(
    (value) => `<option value="${value}"${status === value ? " selected" : ""}>${esc(statusLabel(value))}</option>`,
  ).join("");

  return `<form class="title-form" data-form="title" novalidate>
    <input type="hidden" name="id" value="${esc(draft.id || "")}">
    <input type="hidden" name="source" value="${esc(draft.source || "manual")}">
    <input type="hidden" name="posterData" value="${esc(posterData)}">
    <input type="hidden" name="rating" value="${rating}">
    <input type="hidden" name="catalogStructure" value="${esc(structureId)}">
    <input type="hidden" name="baseSeasons" value="${esc(baseSeasons.join(", "))}">
    <input type="hidden" name="catalogCustomSeasons" value="${esc((customSeasons.length ? customSeasons : activeSeasons).join(", "))}">

    <section class="form-section">
      <div class="form-section-head">
        <h3>${icon("search")}${esc(t("form.searchOnline"))}</h3>
        <span class="tag">${esc(t("form.manualHint"))}</span>
      </div>
      <div class="search-panel">
        <div class="search-line">
          <span class="input-with-icon">${icon("search")}<input type="search" id="onlineSearchInput" placeholder="${esc(t("form.searchPlaceholder"))}" autocomplete="off" aria-label="${esc(t("form.searchOnline"))}"></span>
          <button class="btn btn-primary" type="button" data-action="searchOnline">${icon("search")}${esc(t("form.searchButton"))}</button>
        </div>
        <div class="search-state" id="searchState">${icon("info")}<span>${esc(t("form.searchHint"))}</span></div>
        <div class="search-results" id="searchResults"></div>
      </div>
    </section>

    <section class="form-section">
      <div class="form-section-head"><h3>${icon("film")}${esc(t("form.details"))}</h3></div>
      <div class="form-grid">
        ${field(t("form.title"), `<input type="text" name="title" required value="${esc(draft.title)}" placeholder="${esc(t("form.titlePlaceholder"))}" autocomplete="off">`, "span-2")}
        ${field(t("form.type"), `<select name="type" data-form-type>${typeOptions}</select>`)}
        ${field(t("form.status"), `<select name="status" data-form-status>${statusOptions}</select>`)}
        ${field(t("form.platform"), platformControl(draft.platform))}
        ${field(t("form.year"), `<input type="number" name="year" min="0" max="2100" step="1" value="${year || ""}" inputmode="numeric">`)}
        <div class="span-2" data-group="episodic">
          ${field(t("form.catalogStructure"), `<select name="catalogStructureSelect" data-catalog-structure>${structureSelect}</select>`)}
          <p class="field-hint" data-structure-hint>${esc(structureSummary)}</p>
        </div>
        ${field(t("form.genres"), `<input type="text" name="genres" value="${esc((draft.genres || []).map((g) => translateGenre(g)).join(", "))}" placeholder="${esc(t("form.genresPlaceholder"))}" autocomplete="off">`, "span-2")}
      </div>
    </section>

    <section class="form-section">
      <div class="form-section-head"><h3>${icon("chart")}${esc(t("form.progress"))}</h3></div>
      <div class="form-grid">
        <div class="field field-row span-2" data-group="episodic">
          ${field(t("form.season"), `<input type="number" name="season" min="1" step="1" value="${draft.season || 1}" inputmode="numeric">`)}
          ${field(t("form.episode"), `<input type="number" name="episode" min="0" step="1" value="${draft.episode ?? 1}" inputmode="numeric">`)}
        </div>
        ${field(t("form.seasons"), `<input type="text" name="seasons" value="${esc(sequence)}" placeholder="${esc(t("form.seasonsPlaceholder"))}" autocomplete="off">`, "span-2")}
        <p class="field-hint span-2" data-group="episodic">${esc(t("form.seasonsHint"))}</p>
        ${field(t("form.totalEpisodes"), `<input type="number" name="totalEpisodes" min="0" step="1" value="${total || 0}" inputmode="numeric">`)}
        ${field(t("form.episodeRuntime"), `<input type="number" name="episodeRuntime" min="0" step="1" value="${draft.episodeRuntime || 0}" inputmode="numeric">`)}
        ${field(t("form.minute"), `<input type="number" name="minute" min="0" step="1" value="${draft.minute || 0}" inputmode="numeric">`)}
        <p class="field-hint">${esc(t("form.minuteHint"))}</p>
        ${field(t("form.runtime"), `<input type="number" name="runtime" min="0" step="1" value="${draft.runtime || 0}" inputmode="numeric">`)}
        <p class="field-hint">${esc(t("form.runtimeHint"))}</p>
      </div>
    </section>

    <section class="form-section">
      <div class="form-section-head"><h3>${icon("star")}${esc(t("form.rating"))}</h3><span class="tag">${esc(t("form.ratingHint"))}</span></div>
      <div class="rating-picker">
        <div class="rating-stars" role="group" aria-label="${esc(t("card.rating"))}">${starButtons(rating)}</div>
        <span class="rating-picker-value" id="ratingValue">${rating ? `${formatNumber(rating)} / 10` : esc(t("card.noRating"))}</span>
      </div>
    </section>

    <section class="form-section">
      <div class="form-section-head"><h3>${icon("film")}${esc(t("form.poster"))}</h3></div>
      <div class="poster-editor">
        <div class="poster-preview ${posterValue ? "has-image" : ""}" id="posterPreview">
          ${posterValue ? `<img data-poster src="${esc(posterValue)}" alt="${esc(t("a11y.poster", { title: draft.title || t("form.poster") }))}">` : `<span>${esc(t("form.poster"))}</span>`}
        </div>
        <div class="poster-fields">
          ${field(t("form.posterUrl"), `<input type="url" name="posterUrl" id="posterUrlInput" value="${esc(posterUrl)}" placeholder="https://…" autocomplete="off">`)}
          ${field(t("form.posterUpload"), `<input type="file" name="posterFile" id="posterFileInput" accept="image/*">`)}
          <p class="field-hint">${esc(t("form.posterHint"))}</p>
          <button class="btn btn-sm btn-ghost" type="button" data-action="applyPosterUrl">${icon("external")}${esc(t("action.applyUrl"))}</button>
        </div>
      </div>
    </section>

    <section class="form-section">
      <div class="form-section-head"><h3>${icon("note")}${esc(t("form.overview"))}</h3></div>
      <div class="form-grid">
        ${field(t("form.overview"), `<textarea name="overview" placeholder="${esc(t("form.overviewPlaceholder"))}" rows="3">${esc(draft.overview || "")}</textarea>`, "span-2")}
        ${field(t("form.notes"), `<textarea name="notes" placeholder="${esc(t("form.notesPlaceholder"))}" rows="3">${esc(draft.notes || "")}</textarea>`, "span-2")}
      </div>
    </section>

    <section class="form-section" data-group="episodic">
      <div class="form-section-head"><h3>${icon("sparkles")}${esc(t("form.filler"))}</h3><span class="tag tag-warning">${esc(t("filler.title"))}</span></div>
      <div class="filler-editor">
        <div class="filler-add-row">
          <label class="field"><span>${esc(t("form.episode"))} A</span><input type="number" name="fillerFrom" min="1" step="1" inputmode="numeric"></label>
          <label class="field"><span>${esc(t("form.episode"))} B</span><input type="number" name="fillerTo" min="1" step="1" inputmode="numeric"></label>
          <button class="btn" type="button" data-action="addFiller">${icon("plus")}${esc(t("action.add"))}</button>
          <button class="btn btn-ghost" type="button" data-action="importFormFiller">${icon("sparkles")}${esc(t("filler.import"))}</button>
          <button class="btn btn-sm btn-ghost" type="button" data-action="markPriorFillerSkipped">${icon("skip")}${esc(t("filler.markPriorSkipped"))}</button>
        </div>
        <div class="filler-list" id="fillerList"></div>
      </div>
    </section>

    <div class="form-actions">
      <div class="group">
        ${isEdit ? `<button class="btn btn-danger" type="button" data-action="delete" data-id="${esc(draft.id)}">${icon("trash")}${esc(t("action.delete"))}</button>` : ""}
      </div>
      <div class="group">
        <button class="btn" type="button" data-action="closeModal">${esc(t("action.cancel"))}</button>
        <button class="btn btn-primary" type="submit">${icon("check")}${esc(t("action.save"))}</button>
      </div>
    </div>
  </form>`;
}

function updateProgressFieldState(form) {
  if (!form) return;
  const completed = form.elements.status?.value === "completed";
  for (const name of ["season", "episode"]) {
    const input = form.elements[name];
    if (!input) continue;
    input.disabled = completed;
    input.setAttribute("aria-disabled", String(completed));
  }
}

function updateTypeVisibility(form) {
  if (!form) return;
  const type = form.elements.type?.value || "series";
  const movie = type === "movie";
  $$("[data-group='episodic']", form).forEach((element) => {
    element.hidden = movie;
  });
  updateProgressFieldState(form);
  const runtimeField = form.elements.runtime?.closest(".field");
  if (runtimeField) runtimeField.hidden = !movie;
  const runtimeHint = form.elements.runtime?.closest(".field")?.nextElementSibling;
  if (runtimeHint && runtimeHint.classList.contains("field-hint")) runtimeHint.hidden = !movie;
  const seasonsField = form.elements.seasons?.closest(".field");
  if (seasonsField) seasonsField.hidden = movie;
  // Total episodes and minutes per episode make no sense for a movie.
  ["totalEpisodes", "episodeRuntime"].forEach((name) => {
    const field = form.elements[name]?.closest(".field");
    if (field) field.hidden = movie;
  });
}

function bindTitleFormEvents(form) {
  if (!form) return;
  const platformSelect = form.querySelector("[data-form-platform]");
  platformSelect?.addEventListener("change", () => {
    syncPlatformControl(form);
    handlePlatformChange(form);
  });
  const platformCustom = form.querySelector("[data-form-platform-custom]");
  platformCustom?.addEventListener("change", () => {
    if (form.elements.platform.value === PLATFORM_CUSTOM_VALUE) handlePlatformChange(form);
  });
  const structureSelect = form.querySelector("[data-catalog-structure]");
  structureSelect?.addEventListener("change", () => applyFormStructure(form, structureSelect.value));
  form.elements.status?.addEventListener("change", () => updateProgressFieldState(form));
  syncPlatformControl(form);
  updateProgressFieldState(form);
}

function openTitleForm(title) {
  const isEdit = Boolean(title);
  openModal({
    kind: "title",
    title: isEdit ? t("form.editTitle") : t("form.newTitle"),
    eyebrow: isEdit ? title.title : t("action.new"),
    body: titleForm(title),
  });
  renderDraftFiller();
  const form = $("form[data-form='title']");
  updateTypeVisibility(form);
  bindTitleFormEvents(form);
}

function renderDraftFiller() {
  const container = $("#fillerList");
  if (!container) return;
  if (!draftFiller.length) {
    container.innerHTML = `<div class="filler-empty">${esc(t("filler.none"))}</div>`;
    return;
  }
    container.innerHTML = draftFiller
    .map((range, index) => {
      const skipped = range.status === "skipped";
      const label = skipped ? t("filler.statusSkipped") : t("filler.statusWatched");
      const cls = skipped ? "btn btn-sm btn-ghost" : "btn btn-sm btn-primary";
      return '<div class="filler-item"><span>Ep. ' + formatNumber(range.from) + "\u2013" + formatNumber(range.to) + '</span><div class="group" style="display:flex;gap:0.4rem;align-items:center;"><button class="' + cls + '" type="button" data-action="toggleFillerStatus" data-index="' + index + '">' + (skipped ? icon("skip") : icon("check")) + esc(label) + '</button><button class="btn btn-sm btn-danger" type="button" data-action="removeFiller" data-index="' + index + '">' + icon("trash") + esc(t("action.remove")) + "</button></div></div>";
    })
    .join("");
}

function updatePosterPreview(source, title = "") {
  const preview = $("#posterPreview");
  if (!preview) return;
  const value = String(source || "").trim();
  preview.classList.toggle("has-image", Boolean(value));
  preview.innerHTML = value
    ? `<img data-poster src="${esc(value)}" alt="${esc(t("a11y.poster", { title: title || t("form.poster") }))}">`
    : `<span>${esc(t("form.poster"))}</span>`;
  wirePosterImages(preview);
}

function setRating(form, value) {
  if (!form) return;
  const score = clampInt(value, 0, 10, 0);
  const hidden = form.elements.rating;
  if (hidden) hidden.value = String(score);
  $$(".star-btn", form).forEach((button) => {
    button.classList.toggle("is-on", Number(button.dataset.value) <= score);
    button.setAttribute("aria-pressed", String(Number(button.dataset.value) === score));
  });
  const label = $("#ratingValue");
  if (label) label.textContent = score ? `${formatNumber(score)} / 10` : t("card.noRating");
}

function parseSeasons(text, totalEpisodesValue) {
  const seasons = String(text || "")
    .split(/[,\s]+/)
    .map((entry) => Math.max(0, Math.round(Number(entry) || 0)))
    .filter((entry) => entry > 0);
  if (seasons.length) return seasons;
  const total = Math.max(0, Math.round(Number(totalEpisodesValue) || 0));
  return total ? [total] : [];
}

function formSeasonList(form) {
  return parseSeasons(form.elements.seasons.value, form.elements.totalEpisodes.value);
}

function updateStructureHint(form, counts = formSeasonList(form)) {
  const hint = form.querySelector("[data-structure-hint]");
  if (!hint) return;
  hint.textContent = t("catalog.structureSummary", {
    seasons: formatNumber(counts.length),
    episodes: formatNumber(seasonTotal(counts)),
  });
}

function refreshStructureOptions(form, titleLike) {
  const select = form.querySelector("[data-catalog-structure]");
  if (!select) return;
  const options = structureOptions(titleLike);
  const allowed = new Set(options.map((option) => option.id));
  let current = normalizeStructureId(form.elements.catalogStructure.value || select.value);
  if (!allowed.has(current)) {
    current = "official";
    form.elements.catalogStructure.value = current;
  }
  select.innerHTML = options
    .map((option) => `<option value="${option.id}">${esc(t(option.labelKey))}</option>`)
    .join("");
  select.value = current;
}

/**
 * Switch the catalog edition inside the title form. The absolute episode is
 * kept, then re-located inside the target season layout, so progress survives.
 */
function applyFormStructure(form, nextStructure) {
  const structure = normalizeStructureId(nextStructure);
  const base = parseSeasons(form.elements.baseSeasons.value, "");
  const current = formSeasonList(form);
  const officialBase = baseSeasonsForTitle({
    title: form.elements.title.value,
    baseSeasons: base,
    seasons: current,
  });
  const titleLike = {
    title: form.elements.title.value,
    baseSeasons: officialBase.length ? officialBase : base.length ? base : current,
    catalogCustomSeasons: parseSeasons(form.elements.catalogCustomSeasons.value, ""),
    totalEpisodes: seasonTotal(base) || seasonTotal(current),
    seasons: current,
  };
  let target = [];
  if (structure === "continuous") {
    const total = seasonTotal(titleLike.baseSeasons) || seasonTotal(base) || seasonTotal(current);
    target = total > 0 ? [total] : current.slice();
  } else {
    target = seasonsForStructure(titleLike, structure);
  }
  if (structure === "custom") {
    const custom = parseSeasons(form.elements.catalogCustomSeasons.value, "");
    target = custom.length ? custom : current.slice();
  }
  if (!target.length) target = current.slice();
  if (!target.length) return;

  const global = absoluteEpisode(current, form.elements.season.value, form.elements.episode.value);
  const total = seasonTotal(target);
  const position = positionForAbsolute(target, total ? Math.min(global, total) : global);

  form.elements.seasons.value = target.join(", ");
  form.elements.catalogStructure.value = structure;
  form.elements.totalEpisodes.value = String(total);
  form.elements.season.value = String(position.season);
  form.elements.episode.value = String(position.episode);
  if (titleLike.baseSeasons.length) form.elements.baseSeasons.value = titleLike.baseSeasons.join(", ");
  if (structure === "custom") form.elements.catalogCustomSeasons.value = target.join(", ");
  const select = form.querySelector("[data-catalog-structure]");
  if (select) select.value = structure;
  updateStructureHint(form, target);
}

/**
 * Keep the platform, catalog edition, season layout and progress in sync.
 * Known titles (and scraped titles with a saved base layout) switch to the
 * platform's own structure while preserving the absolute episode.
 */
function handlePlatformChange(form) {
  if (!form) return;
  const current = formSeasonList(form);
  const storedBase = parseSeasons(form.elements.baseSeasons.value, "");
  const titleLike = {
    title: form.elements.title.value,
    baseSeasons: baseSeasonsForTitle({
      title: form.elements.title.value,
      baseSeasons: storedBase.length ? storedBase : current,
      seasons: current,
    }),
    seasons: current,
    totalEpisodes: seasonTotal(storedBase) || seasonTotal(current),
  };
  refreshStructureOptions(form, titleLike);
  if (!knownProfile(titleLike)) {
    updateStructureHint(form, current);
    return;
  }
  applyFormStructure(form, defaultStructureForPlatform(platformValue(form), titleLike));
}

function syncStructureFromPayload(form, payload) {
  if (payload.platform) setPlatformControl(form, payload.platform);
  const titleLike = {
    title: payload.title || form.elements.title.value,
    baseSeasons: baseSeasonsForTitle(payload),
    seasons: sanitizeSeasons(payload.seasons),
    totalEpisodes: payload.totalEpisodes,
  };
  const structure = normalizeStructureId(
    payload.catalogStructure || defaultStructureForPlatform(payload.platform || platformValue(form), titleLike),
  );
  form.elements.baseSeasons.value = (titleLike.baseSeasons.length ? titleLike.baseSeasons : titleLike.seasons).join(", ");
  form.elements.catalogStructure.value = structure;
  form.elements.catalogCustomSeasons.value = titleLike.seasons.join(", ");
  refreshStructureOptions(form, titleLike);
  const select = form.querySelector("[data-catalog-structure]");
  if (select) select.value = structure;
  updateStructureHint(form, titleLike.seasons);
}

function serializeForm(form) {
  const type = form.elements.type.value;
  const isMovie = type === "movie";
  const seasons = isMovie ? [] : parseSeasons(form.elements.seasons.value, form.elements.totalEpisodes.value);
  const baseSeasons = isMovie ? [] : parseSeasons(form.elements.baseSeasons.value, "");
  const total = isMovie ? 0 : Math.max(
    int(form.elements.totalEpisodes.value, 0),
    seasons.reduce((sum, value) => sum + value, 0),
  );
  const rating = clampInt(form.elements.rating.value, 0, 10, 0);
  const posterData = String(form.elements.posterData.value || "").trim();
  const posterUrl = String(form.elements.posterUrl.value || "").trim();
  const poster = posterData || posterUrl;
  const existing = state.titles.find((entry) => entry.id === form.elements.id.value);
  const status = form.elements.status.value;
  const now = new Date().toISOString();
  const completedPosition = status === "completed" && !isMovie && total > 0
    ? positionForGlobal({ seasons, totalEpisodes: total }, total)
    : null;
  const completedMinute = status === "completed" && isMovie
    ? Math.max(0, int(form.elements.runtime.value, 0) || int(form.elements.minute.value, 0))
    : int(form.elements.minute.value, 0);

  return normalizeTitle({
    id: form.elements.id.value || createId("title"),
    title: form.elements.title.value,
    type,
    status,
    platform: platformValue(form),
    genres: form.elements.genres.value,
    year: form.elements.year.value,
    season: isMovie ? 1 : completedPosition?.season ?? form.elements.season.value,
    episode: isMovie ? 0 : completedPosition?.episode ?? form.elements.episode.value,
    minute: isMovie ? completedMinute : status === "completed" ? 0 : form.elements.minute.value,
    seasons,
    baseSeasons: baseSeasons.length ? baseSeasons : seasons,
    catalogStructure: isMovie ? "official" : normalizeStructureId(form.elements.catalogStructure.value),
    catalogCustomSeasons: isMovie ? [] : parseSeasons(form.elements.catalogCustomSeasons.value, ""),
    totalEpisodes: total,
    episodeRuntime: isMovie ? 0 : form.elements.episodeRuntime.value,
    runtime: form.elements.runtime.value,
    rating,
    overview: form.elements.overview.value,
    notes: form.elements.notes.value,
    poster,
    filler: isMovie ? [] : draftFiller,
    source: form.elements.source.value || "manual",
    demo: existing ? Boolean(existing.demo) : false,
    completedAt: status === "completed" ? existing?.completedAt || now : null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  });
}

function submitTitleForm(form) {
  const payload = serializeForm(form);
  if (!payload.title.trim()) {
    form.elements.title.focus();
    form.elements.title.setAttribute("aria-invalid", "true");
    return;
  }
  const index = state.titles.findIndex((entry) => entry.id === payload.id);
  if (index >= 0) state.titles[index] = payload;
  else state.titles.push(payload);
  state.settings.demo = state.settings.demo && state.titles.some((entry) => entry.demo);
  persist();
  closeModal();
  renderView();
  toast(payload.status === "completed"
    ? payload.type === "movie" ? t("toast.movieCompleted") : t("toast.completed")
    : t("toast.saved"));
}

/* --------------------------------------------------------------------------
   Online search inside form
   -------------------------------------------------------------------------- */

function setSearchState(html, offline = false) {
  const container = $("#searchState");
  if (!container) return;
  container.classList.toggle("is-offline", offline);
  container.innerHTML = html;
}

function resetSearchPanel() {
  searchResults = [];
  renderSearchResults();
  const input = $("#onlineSearchInput");
  if (input) input.value = "";
  setSearchState(`${icon("info")}<span>${esc(t("form.searchHint"))}</span>`);
  if (input) input.focus();
}

function markSearchResultUsed(payload) {
  searchResults = [];
  renderSearchResults();
  setSearchState(
    `${icon("check")}<span>${esc(t("form.resultLoaded", { source: sourceLabel(payload.source) }))}</span>` +
      `<button class="btn btn-sm btn-ghost" type="button" data-action="searchAnother">${esc(t("form.searchAnother"))}</button>`,
  );
}

function renderSearchResults() {
  const container = $("#searchResults");
  if (!container) return;
  if (!searchResults.length) {
    container.innerHTML = "";
    return;
  }
  container.innerHTML = searchResults
    .map(
      (result, index) => `<div class="search-result">
        <div class="result-poster ${hueClass(result.title)}">
          <span>${esc((result.title || "?").charAt(0))}</span>
          ${result.poster ? `<img data-poster src="${esc(result.poster)}" alt="${esc(result.title)}" loading="lazy">` : ""}
        </div>
        <div class="result-copy">
          <strong>${esc(result.title)}</strong>
          <div class="result-meta">
            <span class="tag tag-accent">${esc(typeLabel(result.type))}</span>
            ${result.year ? `<span class="tag">${esc(String(result.year))}</span>` : ""}
            <span class="tag">${esc(sourceLabel(result.source))}</span>
            ${result.totalEpisodes ? `<span class="tag">${formatNumber(result.totalEpisodes)} ${esc(t("unit.ep"))}</span>` : ""}
            ${result.runtime ? `<span class="tag">${formatNumber(result.runtime)} ${esc(t("unit.min"))}</span>` : ""}
          </div>
          ${result.overview ? `<p class="result-overview">${esc(result.overview.slice(0, 190))}${result.overview.length > 190 ? "…" : ""}</p>` : ""}
        </div>
        <button class="btn btn-sm btn-primary" type="button" data-action="useResult" data-index="${index}">${esc(t("form.useResult"))}</button>
      </div>`,
    )
    .join("");
  wirePosterImages(container);
}

async function runSearch() {
  const input = $("#onlineSearchInput");
  const form = $("form[data-form='title']");
  if (!input || !form) return;
  const query = input.value.trim();
  if (!query) {
    input.focus();
    return;
  }
  if (!isOnline()) {
    setSearchState(`${icon("wifi-off")}<span>${esc(t("form.searchOffline"))}</span>`, true);
    return;
  }
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  setSearchState(`<span class="spinner"></span><span>${esc(t("form.searching"))}</span>`);
  const i18n = getI18n();
  try {
    const response = await searchTitles(query, { type: "all", signal: searchAbort.signal, lang: i18n.lang, country: i18n.region || "US" });
    if (response.offline) {
      setSearchState(`${icon("wifi-off")}<span>${esc(t("form.searchOffline"))}</span>`, true);
      return;
    }
    searchResults = response.results;
    renderSearchResults();
    if (!searchResults.length) {
      setSearchState(
        `${icon("info")}<span>${esc(response.errors.length ? t("form.searchError") : t("form.searchNoResults"))}</span>`,
        false,
      );
    } else {
      setSearchState(`${icon("check")}<span>${esc(t("form.searchHint"))}</span>`);
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
    setSearchState(`${icon("cloud-off")}<span>${esc(t("form.searchError"))}</span>`, true);
  } finally {
    searchAbort = null;
  }
}

async function useSearchResult(index) {
  const result = searchResults[index];
  const form = $("form[data-form='title']");
  if (!result || !form) return;
  const button = $(`[data-action='useResult'][data-index='${index}']`);
  if (button) button.disabled = true;
  let payload = result;
  try {
    payload = await enrichResult(result, getI18n().lang, getI18n().region);
  } catch {
    payload = result;
  }
  form.elements.title.value = payload.title || form.elements.title.value;
  form.elements.type.value = payload.type || result.type || form.elements.type.value || "series";
  updateTypeVisibility(form);
  form.elements.year.value = payload.year || form.elements.year.value;
  form.elements.genres.value = (payload.genres || []).map((g) => translateGenre(g)).join(", ");
  form.elements.overview.value = payload.overview || form.elements.overview.value;
  if (payload.type === "movie") {
    form.elements.runtime.value = payload.runtime || form.elements.runtime.value;
    form.elements.minute.value = 0;
  } else {
    if (Array.isArray(payload.seasons) && payload.seasons.length) {
      form.elements.seasons.value = payload.seasons.join(", ");
    }
    if (payload.totalEpisodes) form.elements.totalEpisodes.value = payload.totalEpisodes;
    if (payload.episodeRuntime) form.elements.episodeRuntime.value = payload.episodeRuntime;
  }
  if (payload.poster) {
    form.elements.posterData.value = payload.poster.startsWith("data:") ? payload.poster : "";
    form.elements.posterUrl.value = payload.poster.startsWith("data:") ? "" : payload.poster;
    updatePosterPreview(payload.poster, payload.title);
  }
  if (payload.platform) setPlatformControl(form, payload.platform);
  if (payload.type !== "movie") syncStructureFromPayload(form, payload);
  form.elements.source.value = payload.source || "manual";
  updateTypeVisibility(form);
  markSearchResultUsed(payload);
  if (button) button.disabled = false;
  toast(t("form.useResult"));
  form.elements.title.focus();
}

function openStructureModal(title) {
  if (!title) return;
  const current = normalizeStructureId(title.catalogStructure || defaultStructureForPlatform(title.platform, title));
  const options = structureOptions(title)
    .map((option) => `<option value="${option.id}"${option.id === current ? " selected" : ""}>${esc(t(option.labelKey))}</option>`)
    .join("");
  const seasons = sanitizeSeasons(title.seasons).length ? sanitizeSeasons(title.seasons) : seasonsForStructure(title, current);
  const summary = t("catalog.structureSummary", {
    seasons: formatNumber(seasons.length),
    episodes: formatNumber(seasonTotal(seasons)),
  });
  const body = `<form class="quick-adjust-form" data-form="structure" data-id="${esc(title.id)}">
    <p class="field-hint">${esc(t("form.catalogStructureHint"))}</p>
    <div class="form-grid">
      ${field(t("form.catalogStructure"), `<select name="structure" data-structure-quick>${options}</select>`, "span-2")}
      <p class="field-hint span-2" data-structure-quick-hint>${esc(summary)}</p>
    </div>
    <div class="form-actions">
      <div class="group"></div>
      <div class="group">
        <button class="btn" type="button" data-action="closeModal">${esc(t("action.cancel"))}</button>
        <button class="btn btn-primary" type="submit">${icon("check")}${esc(t("action.save"))}</button>
      </div>
    </div>
  </form>`;
  openModal({ kind: "structure", title: t("form.catalogStructure"), eyebrow: title.title, body, small: true });
}

function submitStructureForm(form) {
  const title = state.titles.find((entry) => entry.id === form.dataset.id);
  if (!title) return;
  const structure = normalizeStructureId(form.elements.structure.value);
  const next = applyStructure(title, structure);
  Object.assign(title, next, { updatedAt: new Date().toISOString() });
  persist();
  closeModal();
  renderView();
  toast(t("toast.saved"));
}

function openQuickAdjust(title) {
  if (!title) return;
  const isMovie = title.type === "movie";
  const total = totalEpisodes(title);
  const runtime = isMovie ? (Number(title.runtime) || 0) : (Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45));
  const body = `<form class="quick-adjust-form" data-form="quick-adjust" data-id="${esc(title.id)}">
    <p class="field-hint">${esc(t("card.quickAdjustHint"))}</p>
    <div class="form-grid">
      ${!isMovie ? `<label class="field"><span>${esc(t("form.season"))}</span><input type="number" name="season" min="1" step="1" value="${Math.max(1, Number(title.season) || 1)}" inputmode="numeric"></label>` : ""}
      ${!isMovie ? `<label class="field"><span>${esc(t("form.episode"))}</span><input type="number" name="episode" min="0" step="1" value="${Math.max(0, Number(title.episode) || 0)}" inputmode="numeric"></label>` : ""}
      <label class="field ${isMovie ? "span-2" : "span-2"}"><span>${esc(isMovie ? t("form.minute") : t("form.minute"))}</span><input type="number" name="minute" min="0" max="${runtime || ""}" step="1" value="${Math.max(0, Number(title.minute) || 0)}" inputmode="numeric"></label>
      ${!isMovie && total ? `<p class="field-hint span-2">${esc(t("card.episodesWatched", { count: formatNumber(Math.floor(watchedEpisodes(title))) }))} / ${formatNumber(total)}</p>` : ""}
    </div>
    <div class="form-actions">
      <div class="group"></div>
      <div class="group">
        <button class="btn" type="button" data-action="closeModal">${esc(t("action.cancel"))}</button>
        <button class="btn btn-primary" type="submit">${icon("check")}${esc(t("action.save"))}</button>
      </div>
    </div>
  </form>`;
  openModal({ kind: "quick-adjust", title: t("card.quickAdjust"), eyebrow: title.title, body, small: true });
}

function submitQuickAdjust(form) {
  const id = form.dataset.id;
  const title = state.titles.find((entry) => entry.id === id);
  if (!title) return;
  const now = new Date().toISOString();
  if (title.type === "movie") {
    const runtime = Math.max(0, Number(title.runtime) || 0);
    const before = Math.max(0, Number(title.minute) || 0);
    const next = clampInt(form.elements.minute.value, 0, runtime || 999999, before);
    if (next > before) recordActivity(title, next - before, 0, now);
    title.minute = next;
    title.status = runtime && next >= runtime ? "completed" : "watching";
    title.completedAt = title.status === "completed" ? now : null;
  } else {
    const total = totalEpisodes(title);
    const beforeGlobal = currentGlobalEpisode(title);
    const beforeMinute = Math.max(0, Number(title.minute) || 0);
    const season = clampInt(form.elements.season.value, 1, Math.max(1, (title.seasons || []).length || 999), Math.max(1, Number(title.season) || 1));
    const episode = clampInt(form.elements.episode.value, 0, 9999, Math.max(0, Number(title.episode) || 0));
    const runtime = Math.max(0, Number(title.episodeRuntime) || (title.type === "anime" ? 24 : 45));
    const minute = clampInt(form.elements.minute.value, 0, runtime || 999, beforeMinute);
    // compute new global
    let nextGlobal = episode;
    if (Array.isArray(title.seasons) && title.seasons.length) {
      const sIdx = clampInt(season, 1, title.seasons.length, 1) - 1;
      let sum = 0;
      for (let i = 0; i < sIdx; i += 1) sum += Number(title.seasons[i]) || 0;
      const seasonMax = Number(title.seasons[sIdx]) || 9999;
      nextGlobal = sum + clampInt(episode, 1, seasonMax, 1);
    } else {
      nextGlobal = Math.max(1, episode || 1);
    }
    if (total) nextGlobal = clampInt(nextGlobal, 1, total, beforeGlobal);
    const deltaEpisodes = Math.max(0, nextGlobal - beforeGlobal);
    const deltaMinutes = deltaEpisodes * runtime + Math.max(0, minute - (deltaEpisodes > 0 ? 0 : beforeMinute));
    if (deltaMinutes > 0 || deltaEpisodes > 0) recordActivity(title, deltaMinutes, deltaEpisodes, now);
    const pos = positionForGlobal(title, nextGlobal);
    title.season = pos.season;
    title.episode = pos.episode;
    title.minute = minute;
    if (total && nextGlobal >= total && minute >= runtime && runtime > 0) {
      title.status = "completed";
      title.completedAt = now;
      title.minute = 0;
    } else {
      title.status = "watching";
      title.completedAt = null;
    }
  }
  title.updatedAt = now;
  persist();
  closeModal();
  renderView();
  toast(t("toast.saved"));
}

/* --------------------------------------------------------------------------
   Settings
   -------------------------------------------------------------------------- */

function settingsBody() {
  const info = getI18n();
  const detected = detectDeviceLocale();
  const languageOptions = [
    `<option value="auto"${state.settings.lang === "auto" ? " selected" : ""}>${esc(t("settings.auto"))}</option>`,
    ...SUPPORTED_LANGUAGES.map(
      (code) =>
        `<option value="${code}"${state.settings.lang === code ? " selected" : ""}>${esc(`${LANGUAGE_META[code].native} · ${LANGUAGE_META[code].name}`)}</option>`,
    ),
  ].join("");
  const themeOptions = THEMES.map(
    (theme) => `<button class="theme-option${state.settings.theme === theme ? " is-active" : ""}" type="button" data-action="setTheme" data-value="${theme}">
      <span class="theme-swatch swatch-${theme}"></span><span>${esc(t(`theme.${theme}`))}</span>
    </button>`,
  ).join("");
  const installBlock = isStandalone()
    ? `<span class="tag tag-success">${icon("check")}${esc(t("settings.installed"))}</span>`
    : `<button class="btn btn-primary" type="button" data-action="install">${icon("install")}${esc(t("settings.install"))}</button>`;

  return `<div class="version-card">
      <svg class="brand-mark" viewBox="0 0 48 48" aria-hidden="true">
        <rect x="4" y="10" width="40" height="32" rx="8" fill="none" stroke="currentColor" stroke-width="2.4"></rect>
        <path d="M4 19h40" stroke="currentColor" stroke-width="2.4"></path>
        <path d="m11 10 6 9M22 10l6 9M33 10l6 9" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"></path>
        <path d="M20.5 24.8 31.5 30.5l-11 5.7z" fill="currentColor"></path>
      </svg>
      <div><strong>WatchLog ${esc(t("app.version"))}</strong><span>${esc(t("app.tagline"))}</span></div>
    </div>
    <div class="settings-grid">
      <section class="settings-block">
        <h3>${icon("palette")}${esc(t("settings.appearance"))}</h3>
        <label class="field"><span>${esc(t("settings.language"))}</span><select id="settingsLang">${languageOptions}</select></label>
        <p class="field-hint">${esc(t("settings.languageHint"))}</p>
        <div class="settings-block-inner">
          <p class="field-hint">${esc(t("settings.autoDetected", { language: getLanguageName(detected.lang, info.locale), region: getRegionName(detected.region, info.locale) || detected.region }))}</p>
        </div>
        <p class="field-label">${esc(t("settings.theme"))}</p>
        <div class="theme-grid">${themeOptions}</div>
        <p class="field-hint">${esc(t("settings.themeHint"))}</p>
      </section>

      <section class="settings-block">
        <h3>${icon("database")}${esc(t("settings.data"))}</h3>
        <p class="field-hint">${esc(t("settings.dataHint"))}</p>
        <div class="storage-grid">
          <div class="storage-stat"><span>${esc(t("settings.storage"))}</span><strong>${esc(getStorageMode() === "local" ? t("settings.storageLocal") : t("settings.storageIndexed"))}</strong></div>
          <div class="storage-stat"><span>${esc(t("settings.titlesStored"))}</span><strong>${formatNumber(state.titles.length)}</strong></div>
          <div class="storage-stat"><span>${esc(t("settings.storage"))}</span><strong id="storageUsage">—</strong></div>
          <div class="storage-stat"><span>${esc(t("settings.offlineReady"))}</span><strong>${esc(t("settings.storageIndexed"))}</strong></div>
        </div>
        <div class="data-actions">
          <button class="btn" type="button" data-action="exportFile">${icon("download")}${esc(t("settings.exportFile"))}</button>
          <button class="btn" type="button" data-action="copyJson">${icon("copy")}${esc(t("settings.copyJson"))}</button>
          <button class="btn" type="button" data-action="importFile">${icon("upload")}${esc(t("settings.importFile"))}</button>
        </div>
        <input type="file" id="importFileInput" accept="application/json,.json" hidden>
        <div class="import-box">
          <label class="field"><span>${esc(t("settings.importText"))}</span><textarea id="importText" placeholder="${esc(t("settings.importPlaceholder"))}" rows="3"></textarea></label>
          <label class="field"><span>${esc(t("settings.importMode"))}</span>
            <select id="importMode">
              <option value="merge">${esc(t("settings.importMerge"))}</option>
              <option value="replace">${esc(t("settings.importReplace"))}</option>
            </select>
          </label>
          <button class="btn btn-primary" type="button" data-action="importText">${icon("upload")}${esc(t("action.import"))}</button>
        </div>
        <div class="data-actions">
          <button class="btn" type="button" data-action="loadDemo">${icon("sparkles")}${esc(t("settings.loadDemo"))}</button>
          <button class="btn" type="button" data-action="startScratch">${icon("refresh")}${esc(t("settings.startScratch"))}</button>
          <button class="btn btn-danger" type="button" data-action="resetAll">${icon("trash")}${esc(t("settings.reset"))}</button>
        </div>
      </section>

      <section class="settings-block">
        <h3>${icon("install")}${esc(t("install.title"))}</h3>
        ${installBlock}
        <p class="field-hint">${esc(t("install.text"))}</p>
        ${isIos() ? `<p class="field-hint">${esc(t("install.ios"))}</p>` : ""}
      </section>

      <section class="settings-block">
        <h3>${icon("info")}${esc(t("settings.about"))}</h3>
        <div class="about-list">
          <span>${esc(t("settings.aboutText"))}</span>
          <span><strong>${esc(t("settings.version"))}:</strong> 1.5</span>
          <span><strong>${esc(t("settings.sources"))}:</strong> TVMaze · Jikan · Cinemeta · ${esc(t("source.manual"))}</span>
          <span><strong>${esc(t("settings.license"))}:</strong> PolyForm Noncommercial 1.0.0</span>
        </div>
        <div class="about-links">
          <a class="btn btn-sm" href="LICENSE" target="_blank" rel="noopener">${icon("external")}${esc(t("settings.license"))}</a>
          <a class="btn btn-sm" href="https://wolver-fik.github.io/WatchLog/" target="_blank" rel="noopener">${icon("external")}WatchLog</a>
        </div>
      </section>
    </div>`;
}

function renderSettingsModal() {
  const title = t("settings.title");
  if (els.modal.hidden || els.modal.dataset.kind !== "settings") {
    openModal({ kind: "settings", title, eyebrow: t("app.tagline"), body: settingsBody() });
  } else {
    els.modalTitle.textContent = title;
    els.modalBody.innerHTML = settingsBody();
    wirePosterImages(els.modalBody);
  }
  getStorageEstimate().then((estimate) => {
    const usage = $("#storageUsage");
    if (usage) usage.textContent = estimate.supported ? formatBytes(estimate.usage) : "—";
  });
}

function applyImportedState(incoming, mode) {
  const previousSettings = { ...state.settings };
  if (mode === "merge") {
    state = mergeStates(state, incoming);
    state.settings = { ...state.settings, ...previousSettings };
  } else {
    state = incoming;
    state.settings = {
      ...state.settings,
      lang: previousSettings.lang,
      locale: previousSettings.locale,
      theme: previousSettings.theme,
    };
  }
  state.meta.firstRun = false;
  state.settings.demo = state.titles.some((title) => title.demo);
  setI18nLocale(state.settings.lang, state.settings.locale);
  applyTheme(state.settings.theme, false);
  applyDocumentLanguage();
  applyHeaderLanguageOptions();
  syncStaticLabels();
  persist();
  renderView();
  closeModal();
  toast(t("data.imported"));
}

async function importFromText(text) {
  const mode = $("#importMode")?.value || "replace";
  try {
    const incoming = parseImport(text);
    applyImportedState(incoming, mode);
  } catch {
    toast(t("data.importError"));
  }
}

async function loadDemo() {
  const apply = async () => {
    const current = { ...state.settings };
    state = createDemoState(current);
    persist();
    renderView();
    closeModal();
    toast(t("data.demoLoaded"));
  };
  if (!state.titles.length) {
    await apply();
    return;
  }
  openConfirm({
    title: t("data.confirmDemo"),
    message: t("data.confirmDemo"),
    confirmLabel: t("action.loadDemo"),
    onConfirm: apply,
  });
}

async function startScratch() {
  const apply = async () => {
    const settings = { ...state.settings, demo: false };
    state = defaultState();
    state.settings = settings;
    state.meta.firstRun = false;
    persist();
    renderView();
    closeModal();
    toast(t("data.scratchDone"));
  };
  if (!state.titles.length) {
    await apply();
    return;
  }
  openConfirm({
    title: t("action.startScratch"),
    message: t("data.confirmScratch"),
    confirmLabel: t("action.startScratch"),
    danger: true,
    onConfirm: apply,
  });
}

async function resetAll() {
  openConfirm({
    title: t("action.reset"),
    message: t("data.confirmReset"),
    confirmLabel: t("action.reset"),
    danger: true,
    onConfirm: async () => {
      await resetState();
      const settings = { ...state.settings, demo: false, lang: "auto", locale: null, theme: "crimson" };
      state = defaultState();
      state.settings = settings;
      state.meta.firstRun = false;
      setI18nLocale("auto", null);
      applyTheme("crimson", false);
      applyDocumentLanguage();
      applyHeaderLanguageOptions();
      syncStaticLabels();
      persist();
      renderView();
      closeModal();
      toast(t("data.resetDone"));
    },
  });
}

/* --------------------------------------------------------------------------
   Report
   -------------------------------------------------------------------------- */

function reportTitles(year) {
  return state.titles.filter((title) => {
    const created = String(title.createdAt || "");
    const updated = String(title.updatedAt || "");
    const completed = String(title.completedAt || "");
    return created.startsWith(String(year)) || updated.startsWith(String(year)) || completed.startsWith(String(year));
  });
}

function reportData(year) {
  const y = String(year);
  const titles = state.titles.filter((title) => {
    const activity = title.activityByYear && title.activityByYear[y];
    const hasActivity = activity && ((Number(activity.minutes) || 0) > 0 || (Number(activity.episodes) || 0) > 0);
    const completedThisYear = String(title.completedAt || "").startsWith(y);
    return hasActivity || completedThisYear;
  });
  let minutes = 0;
  let episodes = 0;
  let movies = 0;
  const platforms = new Map();
  const genres = new Map();
  const completedTitles = [];
  const topRated = [];

  for (const title of titles) {
    const activity = title.activityByYear && title.activityByYear[y];
    const titleMins = activity ? Math.max(0, Number(activity.minutes) || 0) : 0;
    const titleEps = activity ? Math.max(0, Number(activity.episodes) || 0) : 0;
    minutes += titleMins;
    if (title.type === "movie") {
      if (String(title.completedAt || "").startsWith(y) || titleMins > 0) movies += 1;
    } else {
      episodes += titleEps;
    }
    const platform = platformLabel(title);
    if (titleMins > 0) platforms.set(platform, (platforms.get(platform) || 0) + titleMins);
    for (const genre of title.genres || []) if (titleMins > 0) genres.set(genre, (genres.get(genre) || 0) + titleMins);
    if (title.status === "completed" && String(title.completedAt || "").startsWith(y)) completedTitles.push(title);
    if (title.rating > 0) topRated.push(title);
  }

  return {
    year,
    titles,
    minutes,
    episodes,
    movies,
    platforms: [...platforms.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    genres: [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
    completedTitles: completedTitles.slice(0, 12),
    topRated: topRated.sort((a, b) => b.rating - a.rating).slice(0, 5),
  };
}

function buildReport(year, format = "md") {
  const data = reportData(year);
  const heading = `${t("report.title")} — ${year}`;
  const generated = `${t("report.generated")}: ${formatDate(new Date())}`;
  const footer = t("report.footer");
  const lines = [];

  if (format === "md") {
    lines.push(`# ${heading}`, "", `_${footer}_`, "", `**${t("report.period")}:** ${year}`, `**${t("report.generated")}:** ${formatDate(new Date())}`, "");
    lines.push(`## ${t("report.total")}`, "", `- **${t("report.total")}:** ${formatMinutes(data.minutes)}`, `- **${t("report.titles")}:** ${formatNumber(data.titles.length)}`, `- **${t("report.episodes")}:** ${formatNumber(data.episodes)}`, `- **${t("report.movies")}:** ${formatNumber(data.movies)}`, "");
    lines.push(`## ${t("report.platforms")}`, "");
    if (data.platforms.length) data.platforms.forEach(([name, minutes]) => lines.push(`- ${name} — ${formatMinutes(minutes)}`));
    else lines.push(`- ${t("analytics.noData")}`);
    lines.push("", `## ${t("report.genres")}`, "");
    if (data.genres.length) data.genres.forEach(([name, minutes]) => lines.push(`- ${translateGenre(name)} — ${formatMinutes(minutes)}`));
    else lines.push(`- ${t("analytics.noData")}`);
    lines.push("", `## ${t("report.topRated")}`, "");
    if (data.topRated.length) data.topRated.forEach((title) => lines.push(`- ${title.title} — ${formatNumber(title.rating)}/10`));
    else lines.push(`- ${t("analytics.noData")}`);
    lines.push("", `## ${t("report.completed")}`, "");
    if (data.completedTitles.length) {
      data.completedTitles.forEach((title) => lines.push(`- ${title.title} — ${formatDate(title.completedAt || title.updatedAt)}`));
    } else {
      lines.push(`- ${t("report.empty")}`);
    }
    lines.push("", "---", "", footer);
  } else {
    lines.push(heading, "", footer, "", `${t("report.period")}: ${year}`, generated, `${t("report.yearlySummary")}: ${t("report.activityOnly")}`, "");
    lines.push(`${t("report.total")}: ${formatMinutes(data.minutes)}`);
    lines.push(`${t("report.titles")}: ${formatNumber(data.titles.length)}`);
    lines.push(`${t("report.episodes")}: ${formatNumber(data.episodes)}`);
    lines.push(`${t("report.movies")}: ${formatNumber(data.movies)}`, "");
    lines.push(`${t("report.platforms")}:`);
    if (data.platforms.length) data.platforms.forEach(([name, minutes]) => lines.push(`  - ${name} — ${formatMinutes(minutes)}`));
    else lines.push(`  - ${t("analytics.noData")}`);
    lines.push("", `${t("report.genres")}:`);
    if (data.genres.length) data.genres.forEach(([name, minutes]) => lines.push(`  - ${translateGenre(name)} — ${formatMinutes(minutes)}`));
    else lines.push(`  - ${t("analytics.noData")}`);
    lines.push("", `${t("report.topRated")}:`);
    if (data.topRated.length) data.topRated.forEach((title) => lines.push(`  - ${title.title} — ${formatNumber(title.rating)}/10`));
    else lines.push(`  - ${t("analytics.noData")}`);
    lines.push("", `${t("report.completed")}:`);
    if (data.completedTitles.length) {
      data.completedTitles.forEach((title) => lines.push(`  - ${title.title} — ${formatDate(title.completedAt || title.updatedAt)}`));
    } else {
      lines.push(`  - ${t("report.empty")}`);
    }
    lines.push("", "---", "", footer);
  }
  return lines.join("\n");
}

function openReport() {
  const year = currentYear();
  reportState = {
    year,
    markdown: buildReport(year, "md"),
    text: buildReport(year, "txt"),
  };
  openModal({
    kind: "report",
    title: t("report.title"),
    eyebrow: `${year} · ${t("analytics.report")}`,
    body: `<p class="view-subtitle">${esc(t("report.subtitle"))}</p>
      <pre class="report-preview">${esc(reportState.markdown)}</pre>
      <div class="modal-actions">
        <button class="btn" type="button" data-action="copyReport">${icon("copy")}${esc(t("report.copy"))}</button>
        <button class="btn" type="button" data-action="downloadReport" data-value="md">${icon("download")}${esc(t("report.downloadMd"))}</button>
        <button class="btn btn-primary" type="button" data-action="downloadReport" data-value="txt">${icon("download")}${esc(t("report.downloadTxt"))}</button>
      </div>`,
  });
}

/* --------------------------------------------------------------------------
   Install / service worker / network
   -------------------------------------------------------------------------- */

function showInstallHelp() {
  openModal({
    kind: "install",
    small: true,
    title: t("install.title"),
    body: `<p class="view-subtitle">${esc(t("install.text"))}</p>
      ${isIos() ? `<p class="field-hint">${esc(t("install.ios"))}</p>` : ""}
      <div class="modal-actions">
        <button class="btn" type="button" data-action="closeModal">${esc(t("install.dismiss"))}</button>
        ${!isIos() ? `<button class="btn btn-primary" type="button" data-action="install">${esc(t("install.button"))}</button>` : ""}
      </div>`,
  });
}

async function installApp() {
  if (isStandalone()) {
    toast(t("settings.installed"));
    return;
  }
  if (deferredPrompt) {
    try {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } catch {
      /* no-op */
    }
    deferredPrompt = null;
    if (els.installBtn) els.installBtn.hidden = true;
    return;
  }
  showInstallHelp();
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* offline features remain available without SW control */
    });
  });
}

/* --------------------------------------------------------------------------
   Events
   -------------------------------------------------------------------------- */

function switchView(view) {
  ui.view = ["catalog", "watching", "watchlist", "analytics"].includes(view) ? view : "catalog";
  state.settings.lastView = ui.view;
  persist();
  renderView();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function clearFilters() {
  ui.filters = { q: "", type: "all", status: "all", platform: "all", genre: "all" };
  ui.sort = "recent";
  renderCatalog();
}

async function importFillerForTitle(id, triggerBtn) {
  const title = state.titles.find((entry) => entry.id === id);
  if (!title) return;
  if (!isOnline()) { toast(t("offline.title")); return; }
  const prevHtml = triggerBtn ? triggerBtn.innerHTML : "";
  if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.innerHTML = '<span class="spinner"></span>' + esc(t("filler.importing")); }
  try {
    const malId = title.source === "jikan" ? Number(title.sourceId) || 0 : 0;
    const res = await fetchAnimeFillerRanges(title.title, { malId });
    if (!res || !res.rangesList || !res.rangesList.length) { toast(t("filler.importNone")); return; }
    title.filler = parseFillerRanges([...(title.filler || []), ...res.rangesList]);
    title.updatedAt = new Date().toISOString();
    persist();
    renderView();
    toast(t("filler.importDone", { count: formatNumber(res.count), ranges: res.ranges }));
  } catch {
    toast(t("filler.importError"));
  } finally {
    if (triggerBtn && document.body.contains(triggerBtn)) { triggerBtn.disabled = false; triggerBtn.innerHTML = prevHtml; }
  }
}

async function importFillerForForm(form, triggerBtn) {
  if (!form) return;
  const query = String(form.elements.title?.value || "").trim();
  if (!query) { toast(t("filler.importMissingTitle")); form.elements.title?.focus(); return; }
  if (!isOnline()) { toast(t("offline.title")); return; }
  const prevHtml = triggerBtn ? triggerBtn.innerHTML : "";
  if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.innerHTML = '<span class="spinner"></span>' + esc(t("filler.importing")); }
  try {
    const res = await fetchAnimeFillerRanges(query);
    if (!res || !res.rangesList || !res.rangesList.length) { toast(t("filler.importNone")); return; }
    draftFiller = parseFillerRanges([...draftFiller, ...res.rangesList]);
    renderDraftFiller();
    toast(t("filler.importDone", { count: formatNumber(res.count), ranges: res.ranges }));
  } catch {
    toast(t("filler.importError"));
  } finally {
    if (triggerBtn && document.body.contains(triggerBtn)) { triggerBtn.disabled = false; triggerBtn.innerHTML = prevHtml; }
  }
}

function handleAction(action, target) {
  const id = target.dataset.id;
  switch (action) {
    case "tab":
      switchView(target.dataset.value);
      break;
    case "new":
      openTitleForm(null);
      break;
    case "settings":
      renderSettingsModal();
      break;
    case "install":
      installApp();
      break;
    case "cycleTheme":
      cycleTheme();
      break;
    case "setTheme":
      applyTheme(target.dataset.value, true);
      break;
    case "closeModal":
      closeModal();
      break;
    case "confirmAction": {
      const handler = confirmHandler;
      confirmHandler = null;
      closeModal();
      if (handler) handler();
      break;
    }
    case "addEpisode":
      addEpisode(id);
      break;
    case "minute":
      addMinutes(id, Number(target.dataset.value) || 1);
      break;
    case "status":
      setTitleStatus(id, target.dataset.value);
      break;
    case "rewatch":
      startRewatch(id);
      break;
    case "skipFiller":
      skipFiller(id);
      break;
    case "importFiller":
      importFillerForTitle(id, target);
      break;
    case "importFormFiller":
      importFillerForForm(target.closest("form"), target);
      break;
    case "quickAdjust": {
      const title = state.titles.find((entry) => entry.id === id);
      if (title) openQuickAdjust(title);
      break;
    }
    case "catalogStructure": {
      const title = state.titles.find((entry) => entry.id === id);
      if (title) openStructureModal(title);
      break;
    }
    case "edit": {
      const title = state.titles.find((entry) => entry.id === id);
      if (title) openTitleForm(title);
      break;
    }
    case "delete": {
      const title = state.titles.find((entry) => entry.id === id);
      if (!title) break;
      openConfirm({
        title: t("action.delete"),
        message: t("data.confirmDelete", { title: title.title }),
        confirmLabel: t("action.delete"),
        danger: true,
        onConfirm: () => {
          state.titles = state.titles.filter((entry) => entry.id !== id);
          state.settings.demo = state.settings.demo && state.titles.some((entry) => entry.demo);
          persist();
          renderView();
          toast(t("toast.deleted"));
        },
      });
      break;
    }
    case "loadDemo":
      loadDemo();
      break;
    case "startScratch":
      startScratch();
      break;
    case "resetAll":
      resetAll();
      break;
    case "clearFilters":
      clearFilters();
      break;
    case "searchOnline":
      runSearch();
      break;
    case "useResult":
      useSearchResult(Number(target.dataset.index));
      break;
    case "searchAnother":
      resetSearchPanel();
      break;
    case "setRating": {
      const form = target.closest("form");
      setRating(form, Number(target.dataset.value));
      break;
    }
    case "addFiller": {
      const form = target.closest("form");
      if (!form) break;
      const from = int(form.elements.fillerFrom.value, 0);
      const to = int(form.elements.fillerTo.value, 0);
      if (from < 1 || to < 1 || from > to) {
        toast(t("filler.invalid"));
        break;
      }
      draftFiller.push({ from, to, status: "watched" });
      draftFiller.sort((a, b) => a.from - b.from);
      form.elements.fillerFrom.value = "";
      form.elements.fillerTo.value = "";
      renderDraftFiller();
      toast(t("filler.added"));
      form.elements.fillerFrom.focus();
      break;
    }
    case "toggleFillerStatus": {
      const idx = Number(target.dataset.index);
      if (draftFiller[idx]) {
        draftFiller[idx].status = draftFiller[idx].status === "skipped" ? "watched" : "skipped";
        renderDraftFiller();
      }
      break;
    }
    case "markPriorFillerSkipped": {
      const form = target.closest("form");
      const cur = form ? absoluteEpisode(formSeasonList(form), form.elements.season?.value, form.elements.episode?.value) : 1;
      draftFiller = draftFiller.map((r) => (r.to <= cur ? { ...r, status: "skipped" } : r));
      renderDraftFiller();
      toast(t("filler.statusSkipped"));
      break;
    }
    case "removeFiller":
      draftFiller.splice(Number(target.dataset.index), 1);
      renderDraftFiller();
      toast(t("filler.removed"));
      break;
    case "applyPosterUrl": {
      const form = target.closest("form");
      if (!form) break;
      const value = form.elements.posterUrl.value.trim();
      form.elements.posterData.value = "";
      updatePosterPreview(value, form.elements.title.value);
      break;
    }
    case "exportFile":
      downloadFile(`watchlog-backup-${new Date().toISOString().slice(0, 10)}.json`, exportState(state));
      toast(t("data.exported"));
      break;
    case "copyJson":
      copyText(exportState(state), t("data.copied"));
      break;
    case "importFile":
      $("#importFileInput")?.click();
      break;
    case "importText": {
      const text = $("#importText")?.value?.trim();
      if (!text) {
        $("#importText")?.focus();
        break;
      }
      importFromText(text);
      break;
    }
    case "generateReport":
      openReport();
      break;
    case "copyReport":
      if (reportState) copyText(reportState.markdown, t("report.copied"));
      break;
    case "downloadReport": {
      if (!reportState) break;
      const format = target.dataset.value === "txt" ? "txt" : "md";
      const content = format === "txt" ? reportState.text : reportState.markdown;
      downloadFile(`watchlog-report-${reportState.year}.${format}`, content, format === "txt" ? "text/plain" : "text/markdown");
      break;
    }
    default:
      break;
  }
}

function bindEvents() {
  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    if (target.tagName === "A" || target.tagName === "BUTTON") event.preventDefault();
    handleAction(target.dataset.action, target);
  });

  document.addEventListener("submit", (event) => {
    const quick = event.target.closest("form[data-form='quick-adjust']");
    if (quick) {
      event.preventDefault();
      submitQuickAdjust(quick);
      return;
    }
    const structure = event.target.closest("form[data-form='structure']");
    if (structure) {
      event.preventDefault();
      submitStructureForm(structure);
      return;
    }
    const form = event.target.closest("form[data-form='title']");
    if (!form) return;
    event.preventDefault();
    submitTitleForm(form);
  });

  document.addEventListener("input", (event) => {
    const input = event.target;
    if (input.matches("[data-filter='q']")) {
      ui.filters.q = input.value;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(renderCatalogResults, REFRESH_DEBOUNCE);
      return;
    }
    if (input.id === "posterUrlInput") {
      const form = input.closest("form");
      if (!form) return;
      form.elements.posterData.value = "";
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => updatePosterPreview(input.value, form.elements.title.value), 260);
      return;
    }
    if (input.matches("form[data-form='title'] [name='seasons']")) {
      const form = input.closest("form");
      if (!form) return;
      form.elements.catalogStructure.value = "custom";
      form.elements.catalogCustomSeasons.value = input.value;
      const select = form.querySelector("[data-catalog-structure]");
      if (select) select.value = "custom";
      updateStructureHint(form);
      return;
    }
    if (input.matches("form[data-form='title'] [name='title']")) {
      const form = input.closest("form");
      if (form) refreshStructureOptions(form, { title: input.value });
    }
  });

  document.addEventListener("change", async (event) => {
    const target = event.target;
    if (target.matches("[data-filter]")) {
      const key = target.dataset.filter;
      if (key === "sort") ui.sort = target.value;
      else ui.filters[key] = target.value;
      renderCatalogResults();
      return;
    }
    if (target.id === "langSelect") {
      applyLanguage(target.value, true);
      return;
    }
    if (target.id === "settingsLang") {
      applyLanguage(target.value, true);
      return;
    }
    if (target.matches("[data-structure-quick]")) {
      const form = target.closest("form[data-form='structure']");
      const title = form ? state.titles.find((entry) => entry.id === form.dataset.id) : null;
      if (form && title) {
        const seasons = seasonsForStructure(title, target.value);
        const hint = form.querySelector("[data-structure-quick-hint]");
        if (hint) {
          hint.textContent = t("catalog.structureSummary", {
            seasons: formatNumber(seasons.length),
            episodes: formatNumber(seasonTotal(seasons)),
          });
        }
      }
      return;
    }
    if (target.matches("[data-form-type]")) {
      updateTypeVisibility(target.closest("form"));
      return;
    }
    if (target.id === "posterFileInput") {
      const form = target.closest("form");
      const file = target.files?.[0];
      if (!form || !file) return;
      try {
        const data = await fileToPoster(file);
        form.elements.posterData.value = data;
        form.elements.posterUrl.value = "";
        updatePosterPreview(data, form.elements.title.value);
      } catch {
        toast(t("data.importError"));
      }
      return;
    }
    if (target.id === "importFileInput") {
      const file = target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const mode = $("#importMode")?.value || "replace";
        applyImportedState(parseImport(text), mode);
      } catch {
        toast(t("data.importError"));
      }
      target.value = "";
    }
  });

  els.modal?.addEventListener("click", (event) => {
    if (event.target === els.modal) closeModal();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.modal.hidden) {
      event.preventDefault();
      closeModal();
    }
    if (event.key === "Enter" && !els.modal.hidden) {
      const tag = event.target.tagName;
      if (tag === "INPUT" && event.target.id === "onlineSearchInput") {
        event.preventDefault();
        runSearch();
      }
    }
  });

  window.addEventListener("online", () => {
    updateOfflineChip();
    toast(t("toast.online"));
    if (!els.modal.hidden && els.modal.dataset.kind === "title") {
      setSearchState(`${icon("info")}<span>${esc(t("form.searchHint"))}</span>`);
    }
  });

  window.addEventListener("offline", () => {
    updateOfflineChip();
    toast(t("toast.offline"));
    if (!els.modal.hidden && els.modal.dataset.kind === "title") {
      setSearchState(`${icon("wifi-off")}<span>${esc(t("form.searchOffline"))}</span>`, true);
    }
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (els.installBtn) els.installBtn.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    if (els.installBtn) els.installBtn.hidden = true;
    state.settings.installed = true;
    persist();
    toast(t("toast.installed"));
  });
}

/* --------------------------------------------------------------------------
   Init
   -------------------------------------------------------------------------- */

function syncDemoTitlesInState(currentState) {
  if (!currentState || !Array.isArray(currentState.titles)) return { state: currentState, changed: false };
  const demos = getDemoTitles();
  const byId = new Map(demos.map((d) => [d.id, d]));
  let changed = false;
  const titles = currentState.titles.map((title) => {
    if (!title || !title.demo) return title;
    const fresh = byId.get(title.id);
    if (!fresh) return title;
    const merged = { ...title };
    const fields = ["overviewI18n","notesI18n","poster","posterFallback","genres","platforms","seasons","filler","totalEpisodes","episodeRuntime","runtime","year","overview","notes","title","type","platform","studio","creator","source","demo"];
    for (const field of fields) {
      const a = JSON.stringify(merged[field] ?? null);
      const b = JSON.stringify(fresh[field] ?? null);
      if (a !== b) { merged[field] = fresh[field]; changed = true; }
    }
    // keep user progress: status, season, episode, minute, rating, rewatchCount, activityByYear, lastWatchedAt, createdAt, updatedAt
    return merged;
  });
  if (!changed) return { state: currentState, changed: false };
  return { state: { ...currentState, titles, meta: { ...(currentState.meta || {}), updatedAt: new Date().toISOString() } }, changed: true };
}

async function init() {
  bindEvents();
  registerServiceWorker();

  state = await loadState();
  setI18nLocale(state.settings.lang, state.settings.locale);
  if (state.settings.lang !== "auto") state.settings.locale = getI18n().locale;
  applyDocumentLanguage();
  applyHeaderLanguageOptions();
  applyTheme(state.settings.theme, false);
  syncStaticLabels();
  updateOfflineChip();
  if (els.installBtn) els.installBtn.hidden = !deferredPrompt && !isStandalone();

  const shouldSeed = !state.titles.length && state.meta.firstRun;
  if (shouldSeed) {
    state = createDemoState(state.settings);
    await saveState(state);
  } else {
    const synced = syncDemoTitlesInState(state);
    if (synced.changed) {
      state = synced.state;
      await saveState(state);
    }
    ready = true;
  }

  ui.view = ["catalog", "watching", "watchlist", "analytics"].includes(state.settings.lastView)
    ? state.settings.lastView
    : "catalog";
  const params = new URLSearchParams(location.search);
  const shortcutView = params.get("view");
  if (["catalog", "watching", "watchlist", "analytics"].includes(shortcutView)) ui.view = shortcutView;
  if (ui.view === "catalog" && !state.titles.length) ui.view = "catalog";
  ready = true;
  renderView();

  if (params.get("action") === "new") {
    openTitleForm(null);
  }
  if (params.toString()) {
    try {
      history.replaceState(null, "", location.pathname);
    } catch {
      /* no-op */
    }
  }

  if (shouldSeed) {
    // Ensure the very first paint has the seeded library but no noisy toast.
    state.settings.demo = true;
    renderDemoBanner();
  }
}

init().catch(() => {
  ready = true;
  state = defaultState();
  setI18nLocale("en", null);
  applyDocumentLanguage();
  applyHeaderLanguageOptions();
  syncStaticLabels();
  renderView();
  toast(t("toast.storageError"));
});

export {
  // Exported for automated verification and debugging.
  analyticsData,
  totalEpisodes,
  watchedEpisodes,
  canonStats,
  buildReport,
};
