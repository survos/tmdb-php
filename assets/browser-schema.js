// Shared by the index builder and the page: both must describe the index the same way.
export const NAME = 'movies';
export const schema = {
  id: 'id',
  fields: { title: { weight: 6 }, original_title: { weight: 4 }, tagline: { weight: 1 }, overview: { weight: 1 } },
  filterable: ['genres', 'language', 'decade'],
  facets: ['genres', 'language', 'decade'],
  sortable: ['pop', 'year'],
  stored: ['id', 'title', 'original_title', 'tagline', 'overview', 'genres', 'language', 'decade', 'year', 'runtime', 'rating', 'votes', 'poster'],
  text: { stopWords: false, stemming: false, cjk: 'bigrams' },
  // pop is 20 × ln(1 + popularity) as a whole number, which downloads far faster than the decimals.
  ranking: { numeric: [{ field: 'pop', factor: 0.0125, max: 1 }] },
};
