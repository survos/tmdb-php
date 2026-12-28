import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:18080';
async function json(path, options = {}) {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(30000), ...options });
    if (!response.ok) throw Error(path + ' ' + response.status + ' ' + (await response.text()).slice(0, 500));
    return response.json();
}
const start = performance.now();
let health;
for (let attempt = 0; ; attempt++) {
    try {
        health = await json('/health');
        break;
    } catch (e) {
        if (e.cause?.code !== 'ECONNREFUSED' || attempt >= 100) throw e;
        await pause(200);
    }
}
console.log('First health response (ms)', performance.now() - start, health);
assert.equal(health.status, 'ok');
assert.equal(health.database, 'fixture.duckdb');
const schema = await json('/api/schema');
assert.equal(schema.index, 'movies');
assert.equal(schema.totalRecords, health.records);
const requests = [0, 1].map(page => ({
    indexName: 'movies_popularity_desc',
    params: { query: 'moonrise', hitsPerPage: 2, page, facets: ['genres'] }
}));
for (let i = 0; i < 3; i++) {
    const t = performance.now();
    const { results } = await json('/api/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests })
    });
    console.log('Search batch (ms)', performance.now() - t);
    assert.deepEqual(results.map(r => r.hits.map(h => h.objectID)), [['3', '2'], ['1']]);
    for (const result of results) {
        assert.equal(result.nbHits, 3);
        assert.deepEqual(result.facets.genres, { Comedy: 2, Drama: 2 });
    }
}
const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    page.on('pageerror', console.error);
    await page.route('**/*', route => new URL(route.request().url()).origin === base
        ? route.continue() : route.abort());
    await page.goto(base);
    await page.locator('#searchbox input').fill('moonrise beta');
    await page.locator('.card-title').filter({ hasText: 'Moonrise Beta' }).first().waitFor();
    await page.locator('.card-title').filter({ hasText: 'Moonrise Alpha' }).waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.card-title').count(), 1);
} finally {
    await browser.close();
}
