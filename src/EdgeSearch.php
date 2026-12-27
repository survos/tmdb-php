<?php
namespace App;

use Survos\SearchBundle\Adapter\EdgeSearch\{EdgeSearchFactory, EdgeSearchParameters};
use Survos\SearchBundle\Search\AbstractSearch;
use Survos\SearchBundle\Search\Filter\{RangeFilter, TermFilter};
use Survos\SearchBundle\Search\ResultSet\ResultSet;

/**
 * Finds, counts and ranks movies in edge-search-server. DuckDB supplies the rows that are shown,
 * unless $standalone: that collection keeps its own copy of them.
 */
final readonly class EdgeSearch
{
    /** Columns the standalone collection returns; its genres column is a list, for the filter. */
    private const array SHOWN = ['title', 'original_title', 'year', 'release_date', 'overview', 'tagline', 'genres_text', 'original_language',
        'certification_us', 'runtime', 'vote_average', 'vote_count', 'popularity', 'poster_path', 'director', 'imdb_id', 'status'];

    public function __construct(private string $dsn, public bool $standalone = false) {}

    /** A movie as the DuckDB search returns it, from a standalone result. */
    public static function row(array $doc, array $columns): array
    {
        $doc = ['id' => (int)$doc['_id'], 'genres' => $doc['genres_text'] ?? null] + $doc;
        return array_combine($columns, array_map(static fn($column) => $doc[$column] ?? null, $columns));
    }

    /** Null when only SQL can express the request, so DuckDB answers it. */
    public function find(SearchRequest $p): ?ResultSet
    {
        // Words only: quotes and minus signs stay plain text, as they are in the DuckDB search.
        $words = trim(preg_replace('/[^\p{L}\p{M}\p{N}]+/u', ' ', implode(' ', $p->tokens)));
        $filters = self::filters($p);
        $sort = $p->sort['relevance'] && $words !== '' ? null : self::sort($p->sort['orderBy']);
        if ($filters === null || $sort === false || ($p->tokens && ($p->sort['semantic'] || $words === ''))
            || ($p->page + 1) * max(1, $p->size) > 10000) {
            return null;
        }
        $search = new class extends AbstractSearch {};
        $ranges = [];
        foreach ($p->facets as $name => $facet) {
            $search->addFacet($name, $facet['label']);
            if ($facet['type'] === 'range') $ranges[] = $name;
        }
        $search->setAdapterConfig(new EdgeSearchParameters(
            collection: $this->standalone ? 'movies_standalone' : 'movies', rangeFacets: $ranges,
            sourceFields: $this->standalone ? self::SHOWN : ['id'],
            highlight: false, fuzzy: false, prefixSearch: false, maxFacetValues: $p->maxValues,
        ));
        $query = $search->createQuery()->setQueryString($words)->setActiveSort($sort)
            ->setActiveHitsPerPage(max(1, $p->size))->setCurrentPage($p->page + 1);
        foreach ($filters as $filter) $query->addActiveFilter($filter);

        try {
            return (new EdgeSearchFactory())->createAdapter($this->dsn)->search($query, $search);
        } catch (\RuntimeException $e) {
            throw new EdgeSearchUnavailable('EdgeSearch is not answering. Switch to DuckDB to keep searching.', previous: $e);
        }
    }

    /** @return string|false|null field:direction, or false for an order the server can't produce */
    private static function sort(array $orderBy): string|false|null
    {
        // The index holds rating and votes as one number, because the server sorts by one field.
        if ($orderBy === [['vote_average', 'desc'], ['vote_count', 'desc']]) return 'rating:desc';
        if (count($orderBy) !== 1) return false;
        [$column, $direction] = $orderBy[0];
        return ($column === 'release_date' ? 'release_day' : $column).':'.$direction;
    }

    /** One OR group per facet and inclusive bounds; anything else is null. SearchRequest has validated the syntax. */
    private static function filters(SearchRequest $p): ?array
    {
        $filters = [];
        foreach ((array)($p->params['facetFilters'] ?? []) as $group) {
            $name = null;
            $values = [];
            foreach ((array)$group as $term) {
                if (str_starts_with($term, '-')) return null;
                [$field, $value] = explode(':', str_starts_with($term, '\\-') ? substr($term, 1) : $term, 2);
                if (($name ??= $field) !== $field) return null;
                $values[] = $value;
            }
            if ($name === null) continue;
            if (isset($filters[$name]) || !in_array($name, ['genres', 'original_language', 'certification_us', 'production_countries', 'status'], true)) return null;
            $filters[$name] = new TermFilter($name, $values);
        }
        foreach ((array)($p->params['numericFilters'] ?? []) as $group) {
            $group = (array)$group;
            if (!$group) continue;
            if (count($group) !== 1 || !preg_match('/^\s*(\w+)\s*(<=|>=|=)\s*(-?\d+(?:\.\d+)?)\s*$/D', $group[0], $m)) return null;
            [, $name, $operator, $bound] = $m;
            $range = $filters[$name] ??= new RangeFilter($name);
            if ($operator !== '<=') {
                if ($range->getMin() !== null) return null;
                $range->setMin((float)$bound);
            }
            if ($operator !== '>=') {
                if ($range->getMax() !== null) return null;
                $range->setMax((float)$bound);
            }
        }
        return $filters;
    }
}
