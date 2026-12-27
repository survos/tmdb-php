<?php
namespace App;

use Survos\SearchBundle\Adapter\DuckDb\DuckDbAdapter;
use Survos\SearchBundle\Search\AbstractSearch;
use Symfony\Component\OptionsResolver\OptionsResolver;

final class Search
{
    // Opened on first use: a standalone EdgeSearch request never needs the file.
    private ?Snapshot $opened = null;
    private Snapshot $snapshot { get => $this->opened ??= new Snapshot(); }
    private readonly array $schema;
    private array $matches = [];

    /** With $edge, edge-search answers every request it can express and DuckDB the rest. */
    public function __construct(private readonly ?EdgeSearch $edge = null)
    {
        $this->schema = Snapshot::profile();
    }

    public function batch(array $requests): array
    {
        $plans = array_map(fn($r) => new SearchRequest($r, $this->schema), $requests);
        return array_map(fn($p) => $this->edge ? ($this->edgeSearch($p) ?? $this->execute($p) + ['engine' => 'duckdb']) : $this->execute($p), $plans);
    }

    private function edgeSearch(SearchRequest $p): ?array
    {
        $start = hrtime(true);
        $result = $this->edge->find($p);
        if ($result === null) return null;
        $timings = ['edgeSearch' => Snapshot::ms($start)];
        $facets = $stats = $hits = [];
        foreach ($result->getFacetDistributions() as $name => $dist) {
            $facets[$name] = (object)($p->facets[$name]['type'] === 'range' ? [] : array_filter($dist->getValues()));
        }
        foreach ($result->getFacetStats() as $name => $stat) $stats[$name] = ['min' => $stat->getMin(), 'max' => $stat->getMax()];
        if ($this->edge->standalone) {
            foreach ($p->size ? $result->getHits() : [] as $hit) $hits[] = Hit::format(EdgeSearch::row($hit->getData(), $this->schema['displayAttributes']), $p);
        }
        $ids = $p->size && !$this->edge->standalone ? array_map(fn($hit) => (int)$hit->getData()['_id'], $result->getHits()) : [];
        if ($ids) {
            $t = hrtime(true);
            // Finding the rowids first lets DuckDB skip the other columns of rows that don't match.
            $columns = implode(', ', array_map(fn($c) => '"'.$c.'"', $this->schema['displayAttributes']));
            $rows = array_column($this->snapshot->rows("SELECT $columns FROM movies WHERE rowid IN (SELECT rowid FROM movies WHERE id IN (".implode(', ', $ids).'))'), null, 'id');
            foreach ($ids as $id) $hits[] = Hit::format($rows[$id], $p);
            $timings['rows'] = Snapshot::ms($t);
        }
        ['totalExact' => $exactTotal, 'facetsExact' => $exactFacets] = $result->getMetadata();
        return ['engine' => $this->edge->standalone ? 'standalone' : 'edge'] + $this->response($p, $hits, $result->getTotalResults(), $facets, $stats, $start, $timings, $exactTotal, $exactFacets);
    }

    private function execute(SearchRequest $p): array
    {
        $start = hrtime(true);
        $schema = $this->schema;
        $adapter = new DuckDbAdapter($this->snapshot->db);
        $options = new OptionsResolver();
        $adapter->configureParameters($options);
        $table = 'movies';
        $params = [];
        $order = [];
        $timings = [];
        $select = array_map(fn($col) => 'd."'.$col.'"', $schema['displayAttributes']);
        $semantic = $p->tokens && $p->sort['semantic'];
        if ($p->tokens) {
            $key = json_encode($semantic ? ['semantic', trim($p->query)] : $p->tokens);
            $cached = isset($this->matches[$key]);
            if (!$cached) {
                $name = 'matches_'.count($this->matches);
                if ($semantic) {
                    (new MovieModel())->candidates($this->snapshot, $name, $p->query);
                } else {
                    $this->textMatches($name, $p->tokens);
                }
                $this->matches[$key] = $name;
            }
            $name = $this->matches[$key];
            $timings[($semantic ? 'semantic' : 'textMatch').($cached ? 'Cached' : '')] = Snapshot::ms($start);
            $extra = '';
            if ($semantic) {
                $extra = ', s.score AS cosine';
                $order[] = 'd.cosine + 0.01 * ln(1 + greatest(coalesce(d.vote_count, 0), 0)) DESC';
                $select[] = 'd.cosine::DOUBLE AS cosine';
            } elseif ($p->sort['relevance']) {
                $tokens = array_fill(0, count($p->tokens), "m.title ILIKE ? ESCAPE '\\'");
                $extra = ", CASE WHEN lower(m.title) = ? THEN 0 WHEN m.title ILIKE ? ESCAPE '\\' THEN 1 WHEN ".
                    implode(' AND ', $tokens).' THEN 2 ELSE 3 END AS title_rank';
                $params = [mb_strtolower(trim($p->query)), SearchRequest::like(trim($p->query)).'%'];
                foreach ($p->tokens as $word) $params[] = '%'.SearchRequest::like($word).'%';
                $order[] = 'd.title_rank';
            }
            $table = "(SELECT m.*$extra FROM movies m JOIN $name s ON m.rowid = s.rid)";
        }
        if (!$semantic) {
            foreach ($p->sort['orderBy'] as [$col, $dir]) $order[] = 'd."'.$col.'" '.$dir.' NULLS LAST';
        }
        // Keep each helper-generated disjunctive request's exact scope for both hits and facets.
        array_push($params, ...$p->bindings);
        $search = new class extends AbstractSearch {};
        $facetColumns = $listFacets = $ranges = [];
        foreach ($p->facets as $key => $facet) {
            $column = 'd."'.$key.'"';
            if ($facet['type'] === 'range') {
                $ranges[$key] = $column;
                continue;
            }
            $search->addFacet($key, $facet['label']);
            if ($facet['multiValued']) {
                $listFacets[] = $key;
                $list = $facet['native'] ? $column : 'string_split('.$column.', '.$this->snapshot->db->quote($facet['separator']).')';
                $facetColumns[$key] = "list_filter($list, lambda x: x <> '')";
            } else {
                $facetColumns[$key] = "nullif($column, '')";
            }
        }
        $search->setResolvedAdapterParameters($options->resolve([
            'table' => $table, 'where' => $p->where, 'params' => $params,
            'selectColumns' => $p->size ? $select : ['d.id'], 'sortColumns' => ['requested' => implode(', ', $order)],
            'facetColumns' => $facetColumns, 'listFacets' => $listFacets, 'maxFacetValues' => $p->maxValues,
        ]));
        $query = $search->createQuery()->setActiveSort('requested')->setActiveHitsPerPage($p->size)->setCurrentPage($p->page + 1);
        $t = hrtime(true);
        $result = $adapter->search($query, $search);
        $timings['adapter'] = Snapshot::ms($t);
        $facets = $stats = $hits = [];
        foreach ($result->getFacetDistributions() as $dist) $facets[$dist->getProperty()] = (object)$dist->getValues();
        if ($ranges) {
            $t = hrtime(true);
            $aggregates = [];
            foreach ($ranges as $key => $column) {
                foreach (['min','max','avg','sum'] as $op) $aggregates[] = "$op($column) AS ".$key.'_'.$op;
            }
            $sql = 'SELECT '.implode(', ', $aggregates)." FROM $table d".($p->where ? ' WHERE '.$p->where : '');
            $row = $this->snapshot->rows($sql, $params)[0];
            foreach ($ranges as $key => $_) {
                $facets[$key] = (object)[];
                if ($row[$key.'_min'] === null) continue;
                foreach (['min','max','avg','sum'] as $op) $stats[$key][$op] = $row[$key.'_'.$op];
            }
            $timings['rangeStats'] = Snapshot::ms($t);
        }
        if ($p->size) {
            foreach ($result->getHits() as $hit) {
                $row = $hit->getData();
                if ($semantic) {
                    $row['_score'] = $row['cosine'];
                    unset($row['cosine']);
                }
                $hits[] = Hit::format($row, $p);
            }
        }
        return $this->response($p, $hits, $result->getTotalResults(), $facets, $stats, $start, $timings);
    }

    private function response(SearchRequest $p, array $hits, int $count, array $facets, array $stats, int $start, array $timings, bool $exactTotal = true, bool $exactFacets = true): array
    {
        return [
            'index' => $p->sort['value'], 'query' => $p->query, 'params' => $p->encoded, 'hits' => $hits,
            'nbHits' => $count, 'page' => $p->page, 'hitsPerPage' => $p->size,
            'nbPages' => $p->size ? (int)ceil(min(10000, $count) / $p->size) : 0,
            'exhaustiveNbHits' => $exactTotal, 'exhaustiveFacetsCount' => $exactFacets, 'exhaustive' => ['nbHits' => $exactTotal, 'facetsCount' => $exactFacets],
            'facets' => (object)$facets, 'facets_stats' => (object)$stats, 'processingTimeMS' => round(Snapshot::ms($start)),
            'processingTimingsMS' => $timings,
        ];
    }

    private function textMatches(string $name, array $tokens): void
    {
        $terms = $params = [];
        foreach ($tokens as $token) {
            $columns = [];
            foreach ($this->schema['searchableAttributes'] as $column) {
                $columns[] = '"'.$column."\" ILIKE ? ESCAPE '\\'";
                $params[] = '%'.SearchRequest::like($token).'%';
            }
            $terms[] = '('.implode(' OR ', $columns).')';
        }
        $this->snapshot->rows("CREATE TEMP TABLE $name AS SELECT rowid AS rid FROM movies WHERE ".implode(' AND ', $terms), $params);
    }
}
