import assert from "node:assert/strict";
import { clearSearchCache, searchTitles } from "../js/scraper.js";

const originalFetch = globalThis.fetch;
const jsonResponse = (payload, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => payload,
});

try {
  const storefrontCalls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.tvmaze.com/search/shows")) {
      return jsonResponse(Array.from({ length: 15 }, (_, index) => ({
        show: {
          id: index + 1,
          name: `Movie Test Related Series ${index + 1}`,
          type: "Scripted",
          language: "English",
          genres: ["Drama"],
        },
      })));
    }
    if (url.includes("api.jikan.moe")) {
      return jsonResponse({
        data: Array.from({ length: 10 }, (_, index) => ({
          mal_id: index + 1,
          title: `Movie Test Anime ${index + 1}`,
          episodes: 12,
          year: 2020,
          images: { jpg: {} },
        })),
      });
    }
    if (url.includes("itunes.apple.com/search")) {
      const country = new URL(url).searchParams.get("country");
      storefrontCalls.push(country);
      if (country !== "US") return jsonResponse({ resultCount: 0, results: [] });
      return jsonResponse({
        resultCount: 1,
        results: [{
          trackId: 987654,
          trackName: "Movie Test",
          releaseDate: "2024-01-01T00:00:00Z",
          trackTimeMillis: 7200000,
          artworkUrl100: "https://example.com/100x100bb.jpg",
          primaryGenreName: "Drama",
          longDescription: "A test movie.",
        }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  clearSearchCache();
  const allResults = await searchTitles("Movie Test", {
    type: "all",
    lang: "es",
    country: "419",
    limit: 14,
    force: true,
  });

  assert.equal(allResults.errors.length, 0, `Unexpected source errors: ${allResults.errors.join(", ")}`);
  assert.ok(allResults.results.some((item) => item.type === "movie" && item.source === "itunes"),
    "The all-sources search should keep a movie result visible.");
  assert.deepEqual(storefrontCalls, ["ES", "US"],
    "The movie search should retry the US storefront when the selected storefront is empty.");

  // A temporary iTunes outage must not cache a partial all-source response.
  clearSearchCache();
  let failMovieSource = true;
  let movieRequests = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("api.tvmaze.com/search/shows")) return jsonResponse([]);
    if (url.includes("api.jikan.moe")) return jsonResponse({ data: [] });
    if (url.includes("itunes.apple.com/search")) {
      movieRequests += 1;
      if (failMovieSource) return jsonResponse({}, false, 503);
      return jsonResponse({
        resultCount: 1,
        results: [{ trackId: 123, trackName: "Retry Movie", trackTimeMillis: 6000000 }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const partial = await searchTitles("Retry Movie", {
    type: "all", lang: "en", country: "US", force: true,
  });
  assert.ok(partial.errors.length > 0, "The simulated iTunes outage should be reported.");
  failMovieSource = false;
  const retried = await searchTitles("Retry Movie", {
    type: "all", lang: "en", country: "US",
  });
  assert.ok(retried.results.some((item) => item.type === "movie"),
    "A previous partial response must not prevent the next search from finding movies.");
  assert.equal(movieRequests, 2, "The movie source should be retried instead of using a partial cache entry.");

  console.log("Movie scraper checks passed.");
} finally {
  globalThis.fetch = originalFetch;
}
