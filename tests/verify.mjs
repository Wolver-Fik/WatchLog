/**
 * WatchLog v1.5 verification suite.
 *
 * Starts an internal static server, launches headless Chromium and validates
 * console cleanliness, responsive layout, tabs, i18n, themes, tracking,
 * analytics, offline search fallback and persistence.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { SUPPORTED_LANGUAGES, getDictionary, getKeys, GENRE_TRANSLATIONS } from "../js/i18n.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shotDir = path.join(root, "tests", "screenshots");
fs.mkdirSync(shotDir, { recursive: true });

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function createServer() {
  return http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://localhost");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith("/")) pathname += "index.html";
    const absolute = path.resolve(root, `.${pathname}`);
    if (!absolute.startsWith(root)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    fs.stat(absolute, (error, stats) => {
      const file = !error && stats.isFile() ? absolute : path.join(root, "index.html");
      fs.readFile(file, (readError, buffer) => {
        if (readError) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
          return;
        }
        response.writeHead(200, {
          "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Cache-Control": "no-store",
          "Service-Worker-Allowed": "/",
        });
        response.end(buffer);
      });
    });
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function staticChecks() {
  const keys = getKeys();
  check(keys.length >= 290, `i18n: expected a full key catalog, found ${keys.length}`);
  for (const lang of SUPPORTED_LANGUAGES) {
    const dict = getDictionary(lang);
    const missing = keys.filter((key) => !String(dict[key] ?? "").trim());
    check(missing.length === 0, `i18n ${lang}: missing or empty keys (${missing.slice(0, 6).join(", ")})`);
  }

  const corruptedGenreKeys = Object.keys(GENRE_TRANSLATIONS).filter((key) => key.includes("?"));
  check(
    corruptedGenreKeys.length === 0,
    `i18n: GENRE_TRANSLATIONS contains corrupted keys (${corruptedGenreKeys.join(", ")})`,
  );
  const corruptedGenreValues = Object.entries(GENRE_TRANSLATIONS).flatMap(([key, translations]) =>
    Object.entries(translations)
      .filter(([, value]) => String(value).includes("?"))
      .map(([lang]) => `${key}.${lang}`),
  );
  check(
    corruptedGenreValues.length === 0,
    `i18n: GENRE_TRANSLATIONS contains corrupted values (${corruptedGenreValues.slice(0, 6).join(", ")})`,
  );

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  check(pkg.version === "1.5.13", "package: version is not 1.5.13");
  check(manifest.name === "WatchLog", "manifest: name is not WatchLog");
  check(manifest.short_name === "WatchLog", "manifest: short_name is not WatchLog");
  check(manifest.version === "1.5.13", "manifest: version is not 1.5.13");
  check(manifest.display === "standalone", "manifest: display is not standalone");
  for (const icon of manifest.icons || []) {
    check(!/^(https?:|\/)/.test(icon.src), `manifest: non-relative icon path ${icon.src}`);
    const iconPath = icon.src.split("?")[0];
    check(fs.existsSync(path.join(root, iconPath)), `manifest: missing icon ${iconPath}`);
  }

  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  check(/watchlog-v1\.5\.13/.test(sw), "service worker: cache name watchlog-v1.5.13 is missing");
  check(/skipWaiting\(\)/.test(sw), "service worker: skipWaiting() is missing");
  check(/clients\.claim\(\)/.test(sw), "service worker: clients.claim() is missing");
  check(!/https?:\/\//.test(sw), "service worker: external URLs are not allowed");

  const license = fs.readFileSync(path.join(root, "LICENSE"), "utf8");
  check(/PolyForm Noncommercial License 1\.0\.0/.test(license), "license: PolyForm title is missing");
  check(/Copyright © 2026 Wolver-Fik/.test(license), "license: copyright line is missing");

  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  check(/\*\*WatchLog v1\.5\*\*/.test(readme), "README: missing v1.5 heading");
  check(
    readme.includes("[PolyForm Noncommercial License 1.0.0](LICENSE) © 2026 Wolver-Fik."),
    "README: license line is missing or altered",
  );
}

function assetChecks() {
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const file of ["icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png"]) {
    const absolute = path.join(root, file);
    check(fs.existsSync(absolute), `icons: ${file} is missing`);
    if (!fs.existsSync(absolute)) continue;
    const buffer = fs.readFileSync(absolute);
    check(buffer.length > 1000, `icons: ${file} is suspiciously small (${buffer.length} bytes)`);
    check(buffer.subarray(0, 8).equals(pngSignature), `icons: ${file} is not a valid PNG`);
  }

  const ico = path.join(root, "favicon.ico");
  check(fs.existsSync(ico), "icons: favicon.ico is missing");
  if (fs.existsSync(ico)) {
    const buffer = fs.readFileSync(ico);
    check(buffer.length > 500, `icons: favicon.ico is suspiciously small (${buffer.length} bytes)`);
    check(buffer.readUInt16LE(0) === 0 && buffer.readUInt16LE(2) === 1, "icons: favicon.ico has an invalid header");
    check(buffer.readUInt16LE(4) >= 1, "icons: favicon.ico contains no images");
  }

  const svg = fs.readFileSync(path.join(root, "favicon.svg"), "utf8");
  check(svg.includes("#090B10"), "icons: favicon.svg is missing the solid dark background");
  check(!/stroke="#e11d48"/i.test(svg), "icons: favicon.svg still draws the old outer frame");
}

async function catalogScraperChecks() {
  const { enrichResult } = await import("../js/scraper.js");
  const { absoluteEpisode, applyStructure, knownProfile, seasonTotal, structureKey } = await import("../js/catalog.js");
  const shippudenVariants = ["Naruto: Shippūden", "Naruto Shippuden", "Naruto: Shippuden", "NARUTO SHIPPUDEN"];
  for (const variant of shippudenVariants) {
    check(
      structureKey(variant) === "narutoshippuden" && knownProfile(variant)?.id === "naruto-shippuden",
      `catalog: title variant "${variant}" was not recognized as Naruto Shippuden`,
    );
  }
  const originalFetch = globalThis.fetch;
  const calls = [];
  const json = (value) => ({ ok: true, json: async () => value });
  const tvmazeSeasons = [57, 32, 18, 25, 24, 31, 24, 20, 21, 28, 220];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("jikan.moe")) {
      return json({
        data: {
          title: "Naruto Shippuden",
          title_english: "Naruto: Shippuuden",
          episodes: 500,
          year: 2007,
          synopsis: "Naruto returns after two and a half years of training.",
          images: { jpg: { large_image_url: "" } },
          genres: [{ name: "Action" }],
          themes: [{ name: "Martial Arts" }],
          demographics: [{ name: "Shounen" }],
          duration: "23 min per ep",
          score: 8.2,
          studios: [{ name: "Pierrot" }],
          status: "Finished Airing",
          aired: { from: "2007-02-15T00:00:00+00:00" },
        },
      });
    }
    if (url.includes("search/shows")) {
      return json([{ show: { id: 488, name: "Naruto Shippuden", type: "Animation", language: "Japanese" } }]);
    }
    if (url.includes("/shows/488/seasons")) {
      return json(tvmazeSeasons.map((episodeOrder, index) => ({ number: index + 1, episodeOrder })));
    }
    if (url.includes("/shows/488/episodes")) return json([]);
    return json({});
  };

  try {
    const enriched = await enrichResult(
      { source: "jikan", sourceId: 1735, title: "Naruto Shippuden", type: "anime", totalEpisodes: 500 },
      "en",
    );
    check(enriched.totalEpisodes === 500, `scraper: Naruto Shippuden should have 500 episodes (found ${enriched.totalEpisodes})`);
    check(Array.isArray(enriched.seasons) && enriched.seasons.length === 21, `scraper: expected 21 official seasons (found ${enriched.seasons?.length})`);
    check(seasonTotal(enriched.seasons) === 500, `scraper: official seasons do not sum to 500 (${seasonTotal(enriched.seasons)})`);
    check(
      calls.some((url) => url.includes("/shows/488/seasons")) && calls.some((url) => url.includes("/shows/488/episodes")),
      "scraper: long anime did not query the TVMaze season/episode breakdown",
    );

    const netflix = { ...enriched, season: 10, episode: 5 };
    const netflixGlobal = absoluteEpisode(netflix.seasons, netflix.season, netflix.episode);
    const crunchyroll = applyStructure(netflix, "crunchyroll");
    check(crunchyroll.catalogStructure === "crunchyroll", "catalog: structure was not switched to Crunchyroll");
    check(crunchyroll.seasons.length === 29, `catalog: expected 29 Crunchyroll parts (found ${crunchyroll.seasons.length})`);
    check(seasonTotal(crunchyroll.seasons) === 500, `catalog: Crunchyroll parts do not sum to 500 (${seasonTotal(crunchyroll.seasons)})`);
    check(
      absoluteEpisode(crunchyroll.seasons, crunchyroll.season, crunchyroll.episode) === netflixGlobal,
      "catalog: absolute episode was not preserved when switching to Crunchyroll",
    );
    const roundTrip = applyStructure(crunchyroll, "netflix");
    check(roundTrip.season === 10 && roundTrip.episode === 5, `catalog: round-trip should restore S10E5 (got S${roundTrip.season}E${roundTrip.episode})`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function catalogPlatformSwitchCheck(browser, base) {
  const { absoluteEpisode, seasonTotal } = await import("../js/catalog.js");
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "dark",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

  const countsFromInput = async (locator) => {
    const value = await locator.inputValue();
    return String(value)
      .split(/[,\s]+/)
      .map((entry) => Number(entry))
      .filter((entry) => Number.isFinite(entry) && entry > 0);
  };

  try {
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelectorAll(".title-card").length >= 8, null, { timeout: 20000 });

    await page.locator(".header-add").click();
    await page.waitForSelector('form[data-form="title"]');
    const form = page.locator('form[data-form="title"]');
    await form.locator('[name="title"]').fill("Naruto: Shippūden");
    await form.locator('[name="type"]').selectOption("anime");
    await form.locator('[name="status"]').selectOption("watching");
    await form.locator('[name="platform"]').selectOption("Netflix");

    // Netflix / TV structure: 21 seasons totalling 500 episodes.
    await form
      .locator('[name="seasons"]')
      .fill("32, 21, 18, 17, 24, 31, 8, 24, 21, 25, 21, 33, 20, 26, 28, 13, 11, 21, 20, 45, 41");
    await form.locator('[name="season"]').fill("10");
    await form.locator('[name="episode"]').fill("5");

    const netflixCounts = await countsFromInput(form.locator('[name="seasons"]'));
    check(netflixCounts.length === 21, `platform switch: expected 21 Netflix seasons (found ${netflixCounts.length})`);
    check(seasonTotal(netflixCounts) === 500, `platform switch: Netflix seasons do not sum to 500 (${seasonTotal(netflixCounts)})`);
    const beforeGlobal = absoluteEpisode(netflixCounts, 10, 5);
    check(beforeGlobal === 201, `platform switch: expected absolute episode 201 before switching (found ${beforeGlobal})`);

    // Changing PLATAFORMA must immediately rewrite ESTRUCTURA DE TEMPORADAS.
    await form.locator('[name="platform"]').selectOption("Crunchyroll");
    await page.waitForFunction(
      () => {
        const node = document.querySelector('form[data-form="title"] [name="seasons"]');
        if (!node) return false;
        const counts = String(node.value).split(/[,\s]+/).filter(Boolean);
        return counts.length === 29;
      },
      null,
      { timeout: 5000 },
    );

    const crunchyrollCounts = await countsFromInput(form.locator('[name="seasons"]'));
    check(crunchyrollCounts.length === 29, `platform switch: expected 29 Crunchyroll parts (found ${crunchyrollCounts.length})`);
    check(
      seasonTotal(crunchyrollCounts) === 500,
      `platform switch: Crunchyroll parts do not sum to 500 (${seasonTotal(crunchyrollCounts)})`,
    );
    check(
      (await form.locator('[data-catalog-structure]').inputValue()) === "crunchyroll",
      "platform switch: the catalog structure select did not follow the platform",
    );
    check(
      (await form.locator('[name="catalogStructure"]').inputValue()) === "crunchyroll",
      "platform switch: the hidden catalog structure was not updated",
    );

    const switchedSeason = Number(await form.locator('[name="season"]').inputValue());
    const switchedEpisode = Number(await form.locator('[name="episode"]').inputValue());
    check(
      absoluteEpisode(crunchyrollCounts, switchedSeason, switchedEpisode) === beforeGlobal,
      `platform switch: absolute episode was lost (S${switchedSeason}E${switchedEpisode})`,
    );

    const baseCounts = await countsFromInput(form.locator('[name="baseSeasons"]'));
    check(baseCounts.length === 21, `platform switch: baseSeasons should stay on the official 21-season layout (found ${baseCounts.length})`);
    check(seasonTotal(baseCounts) === 500, `platform switch: baseSeasons do not sum to 500 (${seasonTotal(baseCounts)})`);

    // Switching back must restore the Netflix position as well.
    await form.locator('[name="platform"]').selectOption("Netflix");
    await page.waitForFunction(
      () => {
        const node = document.querySelector('form[data-form="title"] [name="seasons"]');
        return node && String(node.value).split(/[,\s]+/).filter(Boolean).length === 21;
      },
      null,
      { timeout: 5000 },
    );
    check((await form.locator('[name="season"]').inputValue()) === "10", "platform switch: Netflix season was not restored");
    check((await form.locator('[name="episode"]').inputValue()) === "5", "platform switch: Netflix episode was not restored");

    // Save the Crunchyroll edition and confirm it persists for editing.
    await form.locator('[name="platform"]').selectOption("Crunchyroll");
    await page.waitForFunction(
      () => {
        const node = document.querySelector('form[data-form="title"] [name="seasons"]');
        return node && String(node.value).split(/[,\s]+/).filter(Boolean).length === 29;
      },
      null,
      { timeout: 5000 },
    );
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector("#modal").hidden);

    const card = page.locator(".title-card", { hasText: "Naruto: Shippūden" }).first();
    check(await card.isVisible(), "platform switch: saved title is not visible in the catalog");
    const structureTag = await card.locator('[data-action="catalogStructure"]').textContent();
    check(/Crunchyroll/i.test(structureTag || ""), `platform switch: catalog card did not keep Crunchyroll (${structureTag})`);

    await card.locator('[data-action="edit"]').click();
    await page.waitForSelector('form[data-form="title"]');
    const reopened = page.locator('form[data-form="title"]');
    check((await reopened.locator('[name="platform"]').inputValue()) === "Crunchyroll", "platform switch: platform did not persist");
    const persistedCounts = await countsFromInput(reopened.locator('[name="seasons"]'));
    check(persistedCounts.length === 29, `platform switch: persisted structure is not 29 parts (found ${persistedCounts.length})`);
    check(seasonTotal(persistedCounts) === 500, `platform switch: persisted structure does not sum to 500 (${seasonTotal(persistedCounts)})`);
    await reopened.locator('[data-action="closeModal"]').first().click();
    await page.waitForFunction(() => document.querySelector("#modal").hidden);

    await checkNoErrors(errors, "platform switch");
  } catch (error) {
    failures.push(`platform switch: ${error.message}`);
    try {
      await page.screenshot({ path: path.join(shotDir, "platform-switch-failure.png"), fullPage: true });
    } catch {
      /* no-op */
    }
  } finally {
    await context.close();
  }
}

const failures = [];
let checks = 0;

function check(condition, message) {
  checks += 1;
  if (!condition) failures.push(message);
}

async function tabLabels(page) {
  return page.$$eval("#tabs .tab", (tabs) =>
    tabs.map((tab) => {
      const label = [...tab.querySelectorAll("span")].find((span) => !span.classList.contains("tab-count"));
      return label ? label.textContent.trim() : "";
    }),
  );
}

async function layoutReport(page) {
  return page.evaluate(() => {
    const viewport = window.innerWidth;
    const doc = document.documentElement;
    const header = document.querySelector(".app-header");
    const tabs = document.querySelector("#tabs");
    const view = document.querySelector("#view");
    const tabData = [...document.querySelectorAll("#tabs .tab")].map((tab) => {
      const label = [...tab.querySelectorAll("span")].find((span) => !span.classList.contains("tab-count"));
      const style = label ? getComputedStyle(label) : null;
      const rects = label ? label.getClientRects() : [];
      return {
        text: label ? label.textContent.trim() : "",
        clientWidth: label ? label.clientWidth : 0,
        scrollWidth: label ? label.scrollWidth : 0,
        height: label ? label.getBoundingClientRect().height : 0,
        fontSize: style ? parseFloat(style.fontSize) : 0,
        lineRects: rects.length,
      };
    });
    const truncation = [...document.querySelectorAll(".card-title, .tab span, .tag, .brand-text, .platform, .card-note")]
      .filter((element) => getComputedStyle(element).textOverflow === "ellipsis")
      .map((element) => element.className);
    const scrollable = [...document.querySelectorAll("body *")]
      .filter((element) => {
        const style = getComputedStyle(element);
        return (style.overflowX === "auto" || style.overflowX === "scroll") && element.scrollWidth > element.clientWidth + 1;
      })
      .slice(0, 5)
      .map((element) => `${element.tagName.toLowerCase()}.${String(element.className).split(" ").join(".")}`);
    return {
      viewport,
      docWidth: doc.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      headerTop: header ? header.getBoundingClientRect().top : -1,
      tabsTop: tabs ? tabs.getBoundingClientRect().top : -1,
      tabsBottom: tabs ? tabs.getBoundingClientRect().bottom : -1,
      viewTop: view ? view.getBoundingClientRect().top : -1,
      tabsVisible: tabs ? getComputedStyle(tabs).display !== "none" : false,
      tabData,
      truncation,
      scrollable,
    };
  });
}

async function checkLayout(page, label) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(220);
  const layout = await layoutReport(page);
  check(layout.docWidth <= layout.viewport + 1, `${label}: document overflows horizontally (${layout.docWidth} > ${layout.viewport})`);
  check(layout.bodyWidth <= layout.viewport + 1, `${label}: body overflows horizontally (${layout.bodyWidth} > ${layout.viewport})`);
  check(layout.tabsVisible, `${label}: tabs are hidden`);
  check(layout.tabsTop >= layout.headerTop - 1, `${label}: tabs are not inside the header`);
  check(layout.tabsBottom <= layout.viewTop + 1, `${label}: tabs are not above the main view`);
  check(layout.tabData.length === 4, `${label}: expected 4 tabs, found ${layout.tabData.length}`);
  for (const tab of layout.tabData) {
    check(Boolean(tab.text), `${label}: an empty tab label was found`);
    check(tab.lineRects <= 1, `${label}: tab "${tab.text}" is split across lines`);
    check(tab.height <= tab.fontSize * 1.8, `${label}: tab "${tab.text}" wraps (height ${tab.height})`);
  }
  check(layout.truncation.length === 0, `${label}: text truncation detected (${layout.truncation.join(", ")})`);
  check(layout.scrollable.length === 0, `${label}: horizontal scroll container detected (${layout.scrollable.join(", ")})`);
}

async function checkNoErrors(errors, label) {
  for (const entry of errors) {
    failures.push(`${label}: ${entry}`);
  }
}

async function runViewport(browser, base, name, viewport) {
  const context = await browser.newContext({
    viewport,
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "dark",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    const failure = request.failure();
    const url = request.url();
    if (/tvmaze|jikan|cinemeta|itunes/.test(url)) return;
    if (failure?.errorText === "net::ERR_INTERNET_DISCONNECTED" || failure?.errorText === "net::ERR_FAILED") return;
    errors.push(`requestfailed: ${url} (${failure?.errorText || "unknown"})`);
  });

  try {
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForSelector("#tabs .tab");
    await page.waitForFunction(() => document.querySelectorAll(".title-card").length >= 8, null, { timeout: 20000 });
    await page.waitForTimeout(350);

    // Initial layout and demo library.
    await checkLayout(page, `${name} initial`);
    const labels = await tabLabels(page);
    check(
      JSON.stringify(labels) === JSON.stringify(["Catalog", "Watching", "Watchlist", "Analytics"]),
      `${name}: unexpected initial tab labels (${labels.join(" / ")})`,
    );
    const cardCount = await page.locator(".title-card").count();
    check(cardCount >= 8, `${name}: expected demo cards, found ${cardCount}`);
    check(await page.locator("#demoBanner").isVisible(), `${name}: demo banner is not visible`);
    const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
    check(themeBefore === "crimson", `${name}: default theme is not crimson (${themeBefore})`);
    const posterRatio = await page.locator(".poster").first().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.height > 0 ? rect.width / rect.height : 0;
    });
    check(Math.abs(posterRatio - 2 / 3) < 0.06, `${name}: poster ratio is not 2:3 (${posterRatio.toFixed(3)})`);
    const statusOf = async (title) =>
      (await page.locator(".title-card", { hasText: title }).first().locator(".status-badge").first().textContent()).trim();
    check((await statusOf("Arcane")) === "Completed", `${name}: demo completed status was not normalized`);
    check((await statusOf("Parasite")) === "Completed", `${name}: demo completed movie status was not normalized`);
    check((await statusOf("The Bear")) === "Paused", `${name}: demo paused status was not normalized`);
    check((await statusOf("Frieren")) === "Planned", `${name}: demo planned status was not normalized`);
    check((await statusOf("Dark")) === "Dropped", `${name}: demo dropped status was not normalized`);

    // Planned title should show 0 / total episodes (not started).
    const frierenCard = page.locator(".title-card", { hasText: "Frieren" }).first();
    const frierenProgress = (await frierenCard.locator(".progress-sub").first().textContent()).trim();
    const frierenText = (await frierenCard.textContent()) || "";
    check((/\b0\b/.test(frierenProgress) && /\/\s*28\b/.test(frierenProgress)) || (/0 episodes watched/i.test(frierenText) && /\/\s*28/.test(frierenText)), `${name}: planned title should show 0/28 (${frierenProgress})`);
    const frierenPos = (await frierenCard.locator(".progress-top strong").first().textContent()).trim();
    check(/E00|E0\b|S01\s*[·•]\s*E00/.test(frierenPos), `${name}: planned title should not show episode 1 as started (${frierenPos})`);

    // Filters use canonical values while showing localized labels.
    await page.selectOption('[data-filter="type"]', "movie");
    await page.waitForTimeout(200);
    const movieTitles = (await page.locator(".title-card .card-title").allTextContents()).map((entry) => entry.trim()).sort();
    check(
      JSON.stringify(movieTitles) === JSON.stringify(["Dune: Part Two", "Parasite"]),
      `${name}: type filter returned unexpected titles (${movieTitles.join(" / ")})`,
    );
    await page.selectOption('[data-filter="type"]', "all");
    await page.waitForTimeout(200);
    await page.selectOption('[data-filter="status"]', "completed");
    await page.waitForTimeout(200);
    const completedTitles = (await page.locator(".title-card .card-title").allTextContents()).map((entry) => entry.trim()).sort();
    check(
      JSON.stringify(completedTitles) === JSON.stringify(["Arcane", "Parasite"]),
      `${name}: status filter returned unexpected titles (${completedTitles.join(" / ")})`,
    );
    await page.selectOption('[data-filter="status"]', "all");
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, `${name}-catalog.png`), fullPage: true });

    // Quick adjust control exists on in-progress cards.
    const quickAdjustCount = await page.locator(".title-card", { hasText: "Naruto Shippuden" }).first().locator('[data-action="quickAdjust"]').count();
    check(quickAdjustCount > 0, `${name}: quick adjust button missing on in-progress card`);

    // +1 episode on the demo Naruto entry (crosses no season boundary).
    const naruto = page.locator(".title-card", { hasText: "Naruto Shippuden" }).first();
    const beforeEpisode = (await naruto.locator(".progress-top strong").first().textContent()).trim();
    check(/S08 · E12/.test(beforeEpisode), `${name}: Naruto is not at S08 E12 (${beforeEpisode})`);
    await naruto.locator('[data-action="addEpisode"]').click();
    await page.waitForFunction(
      () => {
        const card = [...document.querySelectorAll(".title-card")].find((entry) => entry.textContent.includes("Naruto Shippuden"));
        return card && /S08 · E13/.test(card.textContent);
      },
      null,
      { timeout: 5000 },
    );
    check(true, `${name}: +1 episode applied`);

    // Skip filler: Naruto is inside 176–196, so the next canon episode is 197 (S08 E22).
    await page
      .locator(".title-card", { hasText: "Naruto Shippuden" })
      .first()
      .locator('[data-action="skipFiller"]')
      .click();
    await page.waitForFunction(
      () => {
        const card = [...document.querySelectorAll(".title-card")].find((entry) => entry.textContent.includes("Naruto Shippuden"));
        return card && /S08 · E22/.test(card.textContent);
      },
      null,
      { timeout: 5000 },
    );
    check(true, `${name}: skip filler jumped to the next canon episode`);

    // Manual title creation (offline-first form, rating, platform, seasons).
    await page.locator(".header-add").click();
    await page.waitForSelector('form[data-form="title"]');
    const form = page.locator('form[data-form="title"]');
    await form.locator('[name="title"]').fill("Verification Title");
    await form.locator('[name="type"]').selectOption("series");
    await form.locator('[name="status"]').selectOption("watching");
    await form.locator('[name="platform"]').selectOption("Netflix");
    await form.locator('[name="seasons"]').fill("5, 5");
    await form.locator('[name="totalEpisodes"]').fill("10");
    await form.locator('[name="season"]').fill("1");
    await form.locator('[name="episode"]').fill("5");
    await form.locator('[data-action="setRating"][data-value="8"]').click();
    await form.locator('button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector("#modal").hidden);
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".card-title")].some((element) => element.textContent.includes("Verification Title")),
    );
    check((await page.locator(".title-card").count()) === 9, `${name}: manual title was not added`);
    const manualCard = page.locator(".title-card", { hasText: "Verification Title" }).first();
    check((await manualCard.locator(".card-rating").textContent()).trim() === "8", `${name}: manual rating was not saved`);

    // Season auto-advance: episode 5 of season 1 is the last one, so +1 moves to S02 E01.
    await manualCard.locator('[data-action="addEpisode"]').click();
    await page.waitForFunction(() => {
      const card = [...document.querySelectorAll(".title-card")].find((entry) => entry.textContent.includes("Verification Title"));
      return card && /S02 · E01/.test(card.textContent);
    });
    check(true, `${name}: season auto-advance applied`);

    // Settings modal: language, themes, data and about blocks.
    await page.locator("#settingsBtn").click();
    await page.waitForSelector("#modal:not([hidden]) .settings-grid");
    check((await page.locator(".settings-block").count()) >= 4, `${name}: settings blocks are missing`);
    check((await page.locator(".theme-option").count()) === 5, `${name}: expected 5 theme options`);
    check(await page.locator("#settingsLang").isVisible(), `${name}: settings language selector is missing`);
    await page.locator('#modal [data-action="closeModal"]').first().click();
    await page.waitForFunction(() => document.querySelector("#modal").hidden);

    // Rewatch completed title increments counter.
    const arcane = page.locator(".title-card", { hasText: "Arcane" }).first();
    await arcane.locator('[data-action="rewatch"]').click();
    await page.waitForTimeout(250);
    const arcaneText = await page.locator(".title-card", { hasText: "Arcane" }).first().textContent();
    check(/↻\s*1/.test(arcaneText || ""), `${name}: rewatch count not shown after rewatch`);
    check((await statusOf("Arcane")) === "Watching", `${name}: rewatch should move title to watching`);

    // Analytics.
    await page.locator('#tabs [data-action="tab"][data-value="analytics"]').click();
    await page.waitForSelector(".analytics-hero");
    check(await page.locator(".kpi").count() >= 4, `${name}: expected at least 4 analytics KPIs`);
    check(await page.locator(".analytics-grid .panel").count() >= 4, `${name}: analytics panels are missing`);
    check(await page.locator(".report-panel").isVisible(), `${name}: report panel is missing`);
    await checkLayout(page, `${name} analytics`);

    // Yearly report generation.
    await page.locator('[data-action="generateReport"]').click();
    await page.waitForSelector(".report-preview");
    const reportText = await page.locator(".report-preview").textContent();
    check(reportText.includes(String(new Date().getFullYear())), `${name}: yearly report is missing the current year`);
    check((await page.locator('#modal [data-action="downloadReport"]').count()) === 2, `${name}: report download buttons are missing`);
    await page.locator('#modal [data-action="closeModal"]').first().click();
    await page.waitForFunction(() => document.querySelector("#modal").hidden);
    await page.screenshot({ path: path.join(shotDir, `${name}-analytics.png`), fullPage: true });

    // Offline metadata search fallback (manual entry stays available).
    await page.locator('#tabs [data-action="tab"][data-value="catalog"]').click();
    await page.waitForSelector("#catalogResults");
    await context.setOffline(true);
    await page.locator(".header-add").click();
    await page.waitForSelector('form[data-form="title"]');
    await page.fill("#onlineSearchInput", "Severance");
    await page.locator('[data-action="searchOnline"]').click();
    await page.waitForFunction(
      () => {
        const state = document.querySelector("#searchState");
        return state && /offline/i.test(state.textContent);
      },
      null,
      { timeout: 5000 },
    );
    check(true, `${name}: offline search fallback shown`);
    await page.locator('[data-action="closeModal"]').first().click();
    await context.setOffline(false);
    await page.waitForTimeout(150);

    // Spanish language switch and exact tab labels.
    await page.selectOption("#langSelect", "es");
    await page.waitForFunction(() => document.querySelector("#tabs .tab span")?.textContent.trim() === "Catálogo");
    const spanish = await tabLabels(page);
    check(
      JSON.stringify(spanish) === JSON.stringify(["Catálogo", "En curso", "Pendientes", "Estadísticas"]),
      `${name}: unexpected Spanish tab labels (${spanish.join(" / ")})`,
    );
    await checkLayout(page, `${name} spanish`);

    // Theme switching.
    await page.locator("#themeBtn").click();
    await page.waitForTimeout(150);
    const themeAfter = await page.evaluate(() => document.documentElement.dataset.theme);
    check(themeAfter === "copper", `${name}: theme did not cycle to copper (${themeAfter})`);

    // Persistence after reload: language, theme and Naruto progress.
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelectorAll(".title-card").length >= 8, null, { timeout: 20000 });
    await page.waitForTimeout(300);
    const persistedLabels = await tabLabels(page);
    check(
      JSON.stringify(persistedLabels) === JSON.stringify(["Catálogo", "En curso", "Pendientes", "Estadísticas"]),
      `${name}: language did not persist (${persistedLabels.join(" / ")})`,
    );
    check((await page.evaluate(() => document.documentElement.dataset.theme)) === "copper", `${name}: theme did not persist`);
    const persistedNaruto = await page
      .locator(".title-card", { hasText: "Naruto Shippuden" })
      .first()
      .locator(".progress-top strong")
      .first()
      .textContent();
    check(/[ST]08 · E22/.test(persistedNaruto.trim()), `${name}: episode progress did not persist (${persistedNaruto.trim()})`);
    const persistedManual = page.locator(".title-card", { hasText: "Verification Title" }).first();
    check(await persistedManual.isVisible(), `${name}: manually added title did not persist`);
    check((await persistedManual.locator(".card-rating").textContent()).trim() === "8", `${name}: rating did not persist`);
    await checkLayout(page, `${name} persisted`);
    await page.screenshot({ path: path.join(shotDir, `${name}-spanish.png`), fullPage: true });

    await checkNoErrors(errors, name);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    try {
      await page.screenshot({ path: path.join(shotDir, `${name}-failure.png`), fullPage: true });
    } catch {
      /* no-op */
    }
  } finally {
    await context.close();
  }
}

async function runOfflinePwaCheck(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "es-ES",
    timezoneId: "Europe/Madrid",
    colorScheme: "dark",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

  try {
    await page.goto(base, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelectorAll(".title-card").length >= 8, null, { timeout: 20000 });
    const detected = await tabLabels(page);
    check(
      JSON.stringify(detected) === JSON.stringify(["Catálogo", "En curso", "Pendientes", "Estadísticas"]),
      `locale detection: unexpected labels (${detected.join(" / ")})`,
    );
    check((await page.evaluate(() => document.documentElement.lang)) === "es", "locale detection: html lang is not es");
    check((await page.locator("#langSelect").inputValue()) === "auto", "locale detection: selector is not on auto");

    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 20000 });
    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.querySelectorAll(".title-card").length >= 8, null, { timeout: 20000 });
    await page.waitForTimeout(250);
    const offlineLabels = await tabLabels(page);
    check(
      JSON.stringify(offlineLabels) === JSON.stringify(["Catálogo", "En curso", "Pendientes", "Estadísticas"]),
      `offline reload: unexpected labels (${offlineLabels.join(" / ")})`,
    );
    await checkLayout(page, "offline reload");
    await page.screenshot({ path: path.join(shotDir, "offline-390x844.png"), fullPage: true });
    await context.setOffline(false);
    await checkNoErrors(errors, "offline/locale");
  } catch (error) {
    failures.push(`offline/locale: ${error.message}`);
    try {
      await page.screenshot({ path: path.join(shotDir, "offline-failure.png"), fullPage: true });
    } catch {
      /* no-op */
    }
  } finally {
    await context.close();
  }
}

const server = createServer();
const base = await listen(server);
console.log(`Verification server: ${base}`);
staticChecks();
assetChecks();
await catalogScraperChecks();

const browser = await chromium.launch({ headless: true });
try {
  await catalogPlatformSwitchCheck(browser, base);
  await runViewport(browser, base, "mobile-390x844", { width: 390, height: 844 });
  await runViewport(browser, base, "tablet-768x1024", { width: 768, height: 1024 });
  await runViewport(browser, base, "desktop-1440x900", { width: 1440, height: 900 });
  await runViewport(browser, base, "small-320x640", { width: 320, height: 640 });
  await runOfflinePwaCheck(browser, base);
} finally {
  await browser.close();
  server.close();
}

console.log(`\nChecks: ${checks} · Failures: ${failures.length}`);
if (failures.length) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  process.exit(1);
}
console.log("✓ WatchLog verification passed.");
