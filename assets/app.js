import { createDuckDBSearchClient } from './search-client.js';

const { widgets, routers, stateMappings, connectors } = window.instantsearch;
const schema = await fetch('/api/schema').then((r) => r.json());

// Title, navbar and footer are rendered server-side (views/base.njk).

// Search engine switch, shown when the server offers more than one. A link can pick one with
// ?engine=, and the last choice is remembered in this browser.
const engineEl = document.querySelector('#search-engine');
const engines = engineEl.dataset.engines.split(',');
const engineNames = { duckdb: 'DuckDB', edge: 'EdgeSearch', standalone: 'EdgeSearch only' };
const linked = new URLSearchParams(location.search).get('engine');
if (engines.includes(linked)) localStorage.setItem('searchEngine', linked);
let engine = localStorage.getItem('searchEngine');
if (!engines.includes(engine)) engine = engineEl.dataset.default;
if (engines.length > 1) {
  engineEl.innerHTML = `<div class="btn-group btn-group-sm" role="group" aria-label="Search engine">${engines
    .map((e) => `<button type="button" class="btn btn-outline-secondary" data-engine="${e}">${engineNames[e]}</button>`).join('')}</div>`;
  const mark = () => {
    for (const b of engineEl.querySelectorAll('button')) {
      b.classList.toggle('active', b.dataset.engine === engine);
      b.setAttribute('aria-pressed', b.dataset.engine === engine);
    }
  };
  engineEl.addEventListener('click', (e) => {
    const picked = e.target.closest('[data-engine]')?.dataset.engine;
    if (!picked || picked === engine) return;
    engine = picked;
    localStorage.setItem('searchEngine', engine);
    mark();
    search.refresh();
  });
  mark();
}

const timingEl = document.querySelector('#timing');
const searchClient = createDuckDBSearchClient({
  engine: () => engine,
  onTiming(t) {
    timingEl.textContent = t.cached
      ? '· cached in browser'
      : `· ${t.roundTripMs} ms round trip (server ${t.dbMs} ms, ${t.requests} quer${t.requests === 1 ? 'y' : 'ies'})`;
  },
});

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
const labelFor = (facet, value) => {
  if (facet.attribute === 'original_language') {
    try { return `${languageNames.of(value)} (${value})`; } catch { return value; }
  }
  return value;
};

const search = window.instantsearch({
  indexName: schema.index,
  searchClient,
  routing: { router: routers.history(), stateMapping: stateMappings.simple() },
  insights: false,
  future: { preserveSharedStateOnUnmount: true },
});

const facetWidgets = schema.facets.map((facet) => {
  const container = document.createElement('div');
  container.className = 'facet mb-3';
  document.querySelector('#facets').append(container);
  const panel = widgets.panel({
    templates: { header: () => facet.label },
    cssClasses: { root: 'card card-body p-2', header: 'fw-semibold small mb-1' },
  });
  if (facet.type === 'range') {
    return panel(widgets.rangeInput)({
      container,
      attribute: facet.attribute,
      // No min/max here: InstantSearch would apply them as refinements and drop
      // NULL rows. Bounds come from facets_stats of the current result set.
      precision: facet.precision,
      cssClasses: {
        form: 'd-flex gap-1 align-items-center',
        input: 'form-control form-control-sm',
        separator: 'small text-secondary',
        submit: 'btn btn-sm btn-outline-primary',
      },
      templates: { separatorText: () => '–', submitText: () => 'Go' },
    });
  }
  return panel(widgets.refinementList)({
    container,
    attribute: facet.attribute,
    limit: facet.limit,
    showMore: facet.showMoreLimit > facet.limit,
    showMoreLimit: facet.showMoreLimit,
    transformItems: (items) => items.map((item) => ({ ...item, label: labelFor(facet, item.label), highlighted: labelFor(facet, item.label) })),
    cssClasses: {
      list: 'list-unstyled mb-0',
      item: 'small',
      label: 'd-flex align-items-center gap-2 w-100',
      checkbox: 'form-check-input mt-0',
      labelText: 'text-truncate',
      count: 'badge rounded-pill text-bg-light ms-auto',
      showMore: 'btn btn-link btn-sm p-0 mt-1',
      disabledShowMore: 'd-none',
    },
  });
});

const posterBase = schema.image?.baseUrl;
const posterAttr = schema.image?.attribute;

// Keywords / Meaning toggle: switches between the keyword index and the semantic one.
// Implemented with connectSortBy so it lives in the URL like any other sort.
const semanticIndex = schema.embedding ? schema.sorts.find((s) => s.semantic)?.value : null;
const keywordIndex = schema.index;
const currentIndex = () => search.helper?.state.index ?? search.indexName;
const modeToggle = semanticIndex
  ? connectors.connectSortBy(({ currentRefinement, refine, widgetParams }, first) => {
    const root = widgetParams.container;
    if (first) {
      root.innerHTML = `
        <div class="btn-group btn-group-sm" role="group" aria-label="Search mode">
          <button type="button" class="btn btn-outline-primary" data-index="${keywordIndex}" title="Every word must appear in the title, tagline or plot">Keywords</button>
          <button type="button" class="btn btn-outline-primary" data-index="${semanticIndex}" title="Ranked by meaning, using ${schema.embedding.model} embeddings (${schema.embedding.dimensions} dimensions)">Meaning</button>
        </div>`;
      root.addEventListener('click', (e) => {
        const index = e.target.closest('[data-index]')?.dataset.index;
        if (index) refine(index);
      });
    }
    for (const b of root.querySelectorAll('[data-index]')) {
      const on = b.dataset.index === currentRefinement || (b.dataset.index === keywordIndex && currentRefinement !== semanticIndex);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on);
    }
    document.querySelector('#sort-by').classList.toggle('d-none', currentRefinement === semanticIndex);
  })({
    container: document.querySelector('#search-mode'),
    items: [{ value: keywordIndex, label: 'Keywords' }, { value: semanticIndex, label: 'Meaning' }],
  })
  : null;

search.addWidgets([
  widgets.configure({ hitsPerPage: schema.hitsPerPage, maxValuesPerFacet: 60 }),
  widgets.searchBox({
    container: '#searchbox',
    placeholder: 'Search titles, taglines and plots…',
    showLoadingIndicator: true,
    cssClasses: { form: 'position-relative', input: 'form-control form-control-lg', submit: 'd-none', reset: 'd-none', loadingIndicator: 'd-none' },
  }),
  widgets.stats({
    container: '#stats',
    templates: {
      text: (d, { html }) => (semanticIndex && d.query && currentIndex() === semanticIndex
        ? html`<strong>${d.nbHits.toLocaleString()}</strong> of the ${schema.embedding.semanticCandidates.toLocaleString()} closest in meaning · ${d.processingTimeMS} ms`
        : html`<strong>${d.nbHits.toLocaleString()}</strong> movies · ${d.processingTimeMS} ms in ${engineNames[search.helper?.lastResults?._rawResults?.[0]?.engine ?? 'duckdb']}`),
    },
  }),
  widgets.sortBy({
    container: '#sort-by',
    items: schema.sorts.filter((s) => !s.semantic).map((s) => ({ value: s.value, label: s.label })),
    cssClasses: { select: 'form-select form-select-sm' },
  }),
  widgets.currentRefinements({
    container: '#current-refinements',
    cssClasses: {
      list: 'list-inline mb-0',
      item: 'list-inline-item badge text-bg-secondary fw-normal me-1 mb-1',
      label: 'me-1',
      category: 'ms-1',
      delete: 'btn btn-sm btn-link text-white p-0 ms-1',
    },
    transformItems: (items) => items.map((item) => ({
      ...item,
      label: schema.facets.find((f) => f.attribute === item.attribute)?.label ?? item.label,
    })),
  }),
  widgets.clearRefinements({
    container: '#clear-refinements',
    templates: { resetLabel: () => 'Clear all' },
    cssClasses: { button: 'btn btn-sm btn-outline-secondary', disabledButton: 'd-none' },
  }),
  widgets.hits({
    container: '#hits',
    cssClasses: { list: 'row row-cols-2 row-cols-sm-3 row-cols-xl-4 g-3 list-unstyled', item: 'col' },
    templates: {
      empty: (results, { html }) => html`<p class="text-secondary">No movies match “${results.query}”.</p>`,
      item: (hit, { html, components }) => html`
        <article class="card h-100 movie-card">
          <a href="/movie/${hit.id}" class="poster-link">
            ${posterBase && hit[posterAttr]
              ? html`<img class="card-img-top poster" loading="lazy" alt="" src="${posterBase}${hit[posterAttr]}" />`
              : html`<div class="card-img-top poster poster-missing">No poster</div>`}
          </a>
          <div class="card-body p-2">
            <h3 class="h6 card-title mb-1"><a class="stretched-link text-reset text-decoration-none" href="/movie/${hit.id}">${components.Highlight({ hit, attribute: 'title' })}</a></h3>
            <div class="small text-secondary mb-1">
              ${hit.year ?? '—'}${hit.runtime ? ` · ${hit.runtime} min` : ''}${hit.certification_us ? ` · ${hit.certification_us}` : ''}
            </div>
            <div class="small mb-1">
              ${hit._score != null ? html`<span class="badge text-bg-info me-1" title="Cosine similarity to your description">${Math.round(hit._score * 100)}% match</span>` : ''}
              <span class="badge text-bg-warning">★ ${Number(hit.vote_average ?? 0).toFixed(1)}</span>
              <span class="text-secondary ms-1">${(hit.vote_count ?? 0).toLocaleString()} votes</span>
            </div>
            ${hit.genres ? html`<div class="small text-secondary text-truncate">${hit.genres}</div>` : ''}
            ${hit.overview ? html`<p class="small mt-2 mb-0 overview">${components.Snippet({ hit, attribute: 'overview' })}</p>` : ''}
          </div>
        </article>`,
    },
  }),
  widgets.pagination({
    container: '#pagination',
    padding: 2,
    cssClasses: {
      list: 'pagination pagination-sm mb-0',
      item: 'page-item',
      link: 'page-link',
      selectedItem: 'active',
      disabledItem: 'disabled',
    },
  }),
  ...facetWidgets,
  ...(modeToggle ? [modeToggle] : []),
]);

search.on('error', ({ error }) => {
  console.error(error);
  timingEl.textContent = `· search error: ${error.message}`;
});
search.start();
