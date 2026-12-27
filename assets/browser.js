import { openMovies } from './browser-index.js';

const form = document.querySelector('#search');
const [status, meter, hits, more] = ['#status', '#meter', '#hits', '#more'].map((s) => document.querySelector(s));
const movies = openMovies(form.dataset.index);
let latest = 0;
let page = 1;

const size = (bytes) => (bytes < 1e5 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const element = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });
const wanted = () => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));

function card({ doc, highlights }) {
  const col = element('div', 'col');
  const article = element('article', 'card h-100 movie-card');
  if (doc.poster) {
    const img = element('img', 'card-img-top poster');
    img.loading = 'lazy';
    img.alt = '';
    img.src = `https://image.tmdb.org/t/p/w342${doc.poster}`;
    article.append(img);
  } else article.append(element('div', 'card-img-top poster poster-missing', 'No poster'));
  const body = element('div', 'card-body p-2');
  const title = element('h2', 'h6 card-title mb-1');
  const link = element('a', 'stretched-link text-reset text-decoration-none', doc.title ?? 'Untitled');
  link.href = `/movie/${doc.id}`;
  if (highlights?.title) link.innerHTML = highlights.title; // escaped by the library, with <mark> around the words
  title.append(link);
  const facts = element('div', 'small text-secondary mb-1', [doc.year ?? '—', doc.runtime && `${doc.runtime} min`].filter(Boolean).join(' · '));
  const votes = element('div', 'small mb-1');
  votes.append(element('span', 'badge text-bg-warning', `★ ${Number(doc.rating ?? 0).toFixed(1)}`), element('span', 'text-secondary ms-1', `${(doc.votes ?? 0).toLocaleString()} votes`));
  body.append(title, facts, votes);
  if (doc.overview) {
    const plot = element('p', 'small mb-0 overview', doc.overview);
    if (highlights?.overview?.includes('<mark>')) plot.innerHTML = highlights.overview;
    body.append(plot);
  }
  article.append(body);
  col.append(article);
  return col;
}

async function run(next = false) {
  const turn = ++latest;
  const request = wanted();
  page = next ? page + 1 : 1;
  if (!next) history.replaceState(null, '', `?${new URLSearchParams(request)}`);
  const before = { ...movies.used };
  const started = performance.now();
  status.textContent = 'Searching…';
  more.disabled = true;
  try {
    const result = await movies.search({ ...request, page });
    if (turn !== latest) return; // a newer search has started
    const cards = result.hits.map(card);
    if (next) hits.append(...cards);
    else hits.replaceChildren(...cards);
    const note = result.partial ? ' with some of these words' : result.corrected ? ' with a similar spelling' : '';
    status.textContent = `${result.total.toLocaleString()}${result.totalExact ? '' : '+'} movies${note}`;
    const requests = movies.used.requests - before.requests;
    meter.textContent = `${size(movies.used.bytes - before.bytes)} downloaded in ${requests} request${requests === 1 ? '' : 's'}, ${Math.round(performance.now() - started)} ms · ${size(movies.used.bytes)} this visit · search servers: 0`;
    more.hidden = hits.childElementCount >= result.total || !cards.length;
  } catch (error) {
    if (turn !== latest) return;
    console.error(error);
    status.textContent = 'The movie index could not be read. Check your connection and try again.';
    if (next) page--;
  } finally {
    if (turn === latest) more.disabled = false;
  }
}

for (const [name, value] of new URLSearchParams(location.search)) if (form.elements[name]) form.elements[name].value = value;
let timer;
form.elements.q.addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(run, 250);
});
form.addEventListener('change', (e) => { if (e.target !== form.elements.q) run(); });
form.addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(timer);
  run();
});
more.addEventListener('click', () => run(true));
run();
