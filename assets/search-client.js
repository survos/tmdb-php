// A minimal InstantSearch search client that talks to our Fastify/DuckDB backend
// instead of Algolia. InstantSearch only needs `search(requests)` returning
// `{ results: [...] }` in the Algolia response shape.
export function createDuckDBSearchClient({
  endpoint = '/api/search',
  cacheSize = 64,
  fetch: fetchImpl = globalThis.fetch.bind(globalThis),
  onTiming = () => {},
  engine = () => '',
} = {}) {
  const cache = new Map();

  return {
    lastTiming: null,

    async search(requests) {
      const body = JSON.stringify({
        requests: requests.map((r) => ({ indexName: r.indexName, params: r.params ?? {} })),
      });
      const url = endpoint + (engine() ? `?engine=${engine()}` : '');
      const key = url + body;
      const cached = cache.get(key);
      if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        this.lastTiming = { ...cached.timing, cached: true, roundTripMs: 0 };
        onTiming(this.lastTiming);
        return structuredClone(cached.json);
      }

      const started = performance.now();
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? `Search failed with HTTP ${res.status}`);
      }
      const json = await res.json();
      const timing = {
        cached: false,
        requests: requests.length,
        roundTripMs: Math.round(performance.now() - started),
        dbMs: Number(res.headers.get('x-search-db-ms')),
        serializeMs: Number(res.headers.get('x-search-serialize-ms')),
      };
      cache.set(key, { json, timing });
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
      this.lastTiming = timing;
      onTiming(timing);
      return structuredClone(json);
    },

    // Facet-value search is not implemented yet; returning no hits keeps widgets working.
    async searchForFacetValues(requests) {
      return requests.map(() => ({ facetHits: [], exhaustiveFacetsCount: true, processingTimeMS: 0 }));
    },

    clearCache() {
      cache.clear();
      return Promise.resolve();
    },
  };
}
