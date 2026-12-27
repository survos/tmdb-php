// Opens the published index files for searching over plain HTTP.
import { SegmentsV2Index, SharedPageCacheV2, httpChunkStore } from '@edge-search/segments';
import { NAME, schema } from './browser-schema.js';

/** `used` counts what every search downloads. */
export function openMovies(url, fetchImpl = globalThis.fetch.bind(globalThis)) {
  const used = { requests: 0, bytes: 0 };
  const index = new SegmentsV2Index({
    name: NAME,
    schema,
    // openCdnSearchIndex ignores alignChunks in 0.5.4 and then reads 64 KB at a time, about three times as much.
    store: httpChunkStore(url, {
      alignChunks: false,
      fetch: async (...request) => {
        const res = await fetchImpl(...request);
        const body = await res.arrayBuffer();
        used.requests++;
        used.bytes += body.byteLength;
        return new Response(body, { status: res.status, headers: res.headers });
      },
    }),
    pages: { pageSize: 16 << 10, coalesceGap: 32 << 10, maxGet: 1 << 20, shared: new SharedPageCacheV2(64 << 20) },
    manifestTtlMs: 3_600_000,
  });

  return {
    used,
    async search({ q = '', genre, decade, language, sort, page = 1, limit = 24 }) {
      const filters = {};
      if (genre) filters.genres = genre;
      if (decade) filters.decade = Number(decade);
      if (language) filters.language = language;
      const order = sort || (q ? '' : 'pop');
      const request = { q, filters, sort: order ? [{ field: order, dir: 'desc' }] : undefined, page, limit, highlight: Boolean(q) };
      let result = await index.search({ ...request, prefix: true, fuzzy: false });
      // Look for misspellings only when the words as typed match nothing.
      const missed = q && (!result.total || result.meta?.fallback);
      if (missed) result = await index.search({ ...request, prefix: true, fuzzy: true });
      const partial = Boolean(result.meta?.fallback);
      return { ...result, corrected: Boolean(missed && result.total && !partial), partial };
    },
  };
}
