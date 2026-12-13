import assert from "node:assert/strict";
import { clearSearchCache, enrichResult, searchTitles } from "../js/scraper.js";

const originalFetch = globalThis.fetch;
const jsonResponse = (payload, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => payload,
});

try {
  // 1) "all" search keeps the Cinemeta movie visible even when TVMaze/Jikan fill the list.
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.tvmaze.com/search/shows")) {
      return jsonResponse(Array.from({ length: 15 }, (_, index) => ({
        show: { id: index + 1, name: `Movie Test Related Series ${index + 1}`, type: "Scripted", language: "English", genres: ["Drama"] },
      })));
    }
    if (url.includes("api.jikan.moe")) {
      return jsonResponse({
        data: Array.from({ length: 10 }, (_, index) => ({
          mal_id: index + 1, title: `Movie Test Anime ${index + 1}`, episodes: 12, year: 2020, images: { jpg: {} },
        })),
      });
    }
    if (url.includes("v3-cinemeta.strem.io/catalog/movie/top/search=")) {
      assert.ok(url.endsWith("search=Movie%20Test.json"), `Unexpected Cinemeta URL: ${url}`);
      return jsonResponse({
        metas: [{
          id: "tt1234567",
          imdb_id: "tt1234567",
          name: "Movie Test",
          year: "2024",
          poster: "https://images.metahub.space/poster/small/tt1234567/img",
          genres: ["Drama"],
          imdbRating: "7.8",
          runtime: "2h 10min",
          description: "A test movie.",
        }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  clearSearchCache();
  const all = await searchTitles("Movie Test", { type: "all", lang: "en", country: "US", limit: 14, force: true });
  assert.equal(all.errors.length, 0, `Unexpected source errors: ${all.errors.join(", ")}`);
  const movie = all.results.find((item) => item.type === "movie" && item.source === "cinemeta");
  assert.ok(movie, "The all-sources search should keep a Cinemeta movie result visible.");
  assert.equal(movie.sourceId, "tt1234567");
  assert.equal(movie.year, 2024);
  assert.equal(movie.runtime, 130, "Runtime '2h 10min' should become 130 minutes.");
  assert.equal(movie.rating, 7.8);
  assert.ok(movie.poster.includes("/poster/medium/"), "Poster should be upgraded to the medium size.");

  // 2) Enrichment: localized title + fuller synopsis from Wikidata/Wikipedia.
  const plot = "Bruce es un reportero de televisión frustrado que culpa a Dios de sus desgracias. Una noche recibe la oferta de ocupar su lugar y descubre que el trabajo es mucho más difícil de lo que parecía. Mientras gestiona las plegarias de todo el mundo, su vida personal se desmorona.";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt1234567.json")) {
      return jsonResponse({ meta: { id: "tt1234567", name: "Movie Test", year: "2024", runtime: "131 min", description: "Short outline.", genres: ["Drama", "Sci-Fi"], imdbRating: "7.9" } });
    }
    if (url.includes("wikidata.org/w/api.php") && url.includes("list=search")) {
      assert.ok(decodeURIComponent(url).includes("haswbstatement:P345=tt1234567"), "Wikidata must be queried by IMDb id.");
      return jsonResponse({ query: { search: [{ title: "Q42" }] } });
    }
    if (url.includes("wikidata.org/w/api.php") && url.includes("wbgetentities")) {
      return jsonResponse({ entities: { Q42: { labels: { es: { language: "es", value: "Película de Prueba" } }, sitelinks: { eswiki: { site: "eswiki", title: "Película de Prueba" } } } } });
    }
    if (url.includes("es.wikipedia.org/w/api.php")) {
      return jsonResponse({ query: { pages: [{ title: "Película de Prueba", extract: `Película de Prueba es una película de 2024.\n\n\n== Argumento ==\n${plot}\n\n== Reparto ==\nAlguien.` }] } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const enriched = await enrichResult(movie, "es");
  assert.equal(enriched.type, "movie");
  assert.equal(enriched.runtime, 131);
  assert.equal(enriched.title, "Película de Prueba", "Title should be localized to the app language.");
  assert.equal(enriched.originalTitle, "Movie Test");
  assert.ok(enriched.overview.startsWith("Bruce es un reportero"), "Synopsis should come from the Argumento section.");
  assert.ok(!enriched.overview.includes("Reparto"), "Synopsis must stop at the next section.");
  assert.deepEqual(enriched.genres, ["Drama", "Sci-Fi"]);

  // 2b) If Wikidata/Wikipedia fail, keep the Cinemeta title and synopsis.
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt1234567.json")) {
      return jsonResponse({ meta: { id: "tt1234567", name: "Movie Test", year: "2024", runtime: "131 min", description: "Short outline." } });
    }
    throw new Error(`offline: ${url}`);
  };
  const fallback = await enrichResult(movie, "es");
  assert.equal(fallback.title, "Movie Test");
  assert.equal(fallback.overview, "Short outline.");
  assert.equal(fallback.runtime, 131);

  // 2c) Spanish regional titles: Wikidata has no label, the article names them.
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("v3-cinemeta.strem.io/meta/movie/tt1234567.json")) {
      return jsonResponse({ meta: { id: "tt1234567", name: "Bruce Almighty", year: "2003", runtime: "101 min", description: "Short outline." } });
    }
    if (url.includes("wikidata.org/w/api.php") && url.includes("list=search")) return jsonResponse({ query: { search: [{ title: "Q7" }] } });
    if (url.includes("wikidata.org/w/api.php") && url.includes("wbgetentities")) {
      return jsonResponse({ entities: { Q7: { labels: {}, sitelinks: { eswiki: { site: "eswiki", title: "Como Dios (película)" } } } } });
    }
    if (url.includes("es.wikipedia.org/w/api.php")) {
      return jsonResponse({ query: { pages: [{ extract: "Bruce Almighty (titulada Como Dios en España y Todopoderoso en Hispanoamérica) es una película estadounidense de comedia de 2003.\n\n== Argumento ==\n" + plot + "\n" }] } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const latam = await enrichResult(movie, "es", "UY");
  assert.equal(latam.title, "Todopoderoso", "Uruguay should get the Hispanoamérica title.");
  const latam419 = await enrichResult(movie, "es", "419");
  assert.equal(latam419.title, "Todopoderoso");
  const spain = await enrichResult(movie, "es", "ES");
  assert.equal(spain.title, "Como Dios", "Spain should get the España title.");
  assert.equal(spain.originalTitle, "Bruce Almighty");

  // 3) A temporary Cinemeta outage must not cache a partial all-source response.
  clearSearchCache();
  let failMovieSource = true;
  let movieRequests = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.tvmaze.com/search/shows")) return jsonResponse([]);
    if (url.includes("api.jikan.moe")) return jsonResponse({ data: [] });
    if (url.includes("v3-cinemeta.strem.io/catalog/movie/top/search=")) {
      movieRequests += 1;
      if (failMovieSource) return jsonResponse({}, false, 503);
      return jsonResponse({ metas: [{ id: "tt7654321", imdb_id: "tt7654321", name: "Retry Movie", year: "2020", runtime: "100 min" }] });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const partial = await searchTitles("Retry Movie", { type: "all", lang: "en", country: "US", force: true });
  assert.ok(partial.errors.length > 0, "The simulated Cinemeta outage should be reported.");
  failMovieSource = false;
  const retried = await searchTitles("Retry Movie", { type: "all", lang: "en", country: "US" });
  assert.ok(retried.results.some((item) => item.type === "movie"),
    "A previous partial response must not prevent the next search from finding movies.");
  assert.equal(movieRequests, 3, "Failed search retries once; the next search must hit the source again, not a partial cache.");

  console.log("Movie scraper checks passed.");
} finally {
  globalThis.fetch = originalFetch;
}
