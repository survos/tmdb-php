<?php
namespace App;

use InvalidArgumentException;

final class SearchRequest
{
    public array $params, $sort, $tokens, $facets, $bindings = [];
    public string $query, $where, $encoded;
    public int $size, $page, $maxValues;

    public function __construct(mixed $request, array $schema)
    {
        if (!$request instanceof \stdClass) {
            throw new InvalidArgumentException('each request must be an object');
        }
        $params = $request->params ?? new \stdClass();
        if (is_string($params)) {
            $parsed = [];
            foreach (explode('&', $params) as $part) {
                if ($part === '') continue;
                [$key, $value] = array_pad(explode('=', $part, 2), 2, '');
                $value = urldecode($value);
                $decoded = json_decode($value);
                $parsed[urldecode($key)] = json_last_error() === JSON_ERROR_NONE ? $decoded : $value;
            }
            $params = (object)$parsed;
        }
        if (!$params instanceof \stdClass) throw new InvalidArgumentException('params must be an object or encoded string');
        $p = (array)$params;
        if (!array_key_exists('query', $p) && is_string($request->query ?? null)) $p['query'] = $request->query;
        $this->params = $p;
        $encoded = [];
        foreach ($p as $key => $value) {
            $value = is_string($value) ? $value : json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            $encoded[] = urlencode($key).'='.urlencode($value);
        }
        $this->encoded = str_replace('%2A', '*', implode('&', $encoded));
        $index = $request->indexName ?? $schema['index'];
        $sorts = array_column($schema['sorts'], null, 'value');
        $this->sort = (is_string($index) ? $sorts[$index] ?? null : null) ?? throw new InvalidArgumentException('unknown index');
        $this->size = self::integer($p['hitsPerPage'] ?? null, 0, 100, $schema['hitsPerPage']);
        $this->page = self::integer($p['page'] ?? null, 0, 100000, 0);
        $this->maxValues = self::integer($p['maxValuesPerFacet'] ?? null, 1, 200, 10);
        if ($this->page * $this->size > 10000) throw new InvalidArgumentException('pagination is limited to 10000 results');
        foreach (['filters','tagFilters','optionalFilters','aroundLatLng','insideBoundingBox'] as $key) {
            if (!empty($p[$key])) throw new InvalidArgumentException("parameter $key is not supported");
        }
        foreach (['highlightPreTag', 'highlightPostTag'] as $tag) {
            if (isset($p[$tag]) && !is_string($p[$tag])) throw new InvalidArgumentException("invalid $tag");
        }
        $this->query = is_string($p['query'] ?? null) ? mb_substr($p['query'], 0, 200) : '';
        $this->tokens = array_values(array_slice(array_unique(preg_split('/\s+/u', mb_strtolower($this->query), flags: PREG_SPLIT_NO_EMPTY)), 0, 8));
        $known = array_column($schema['facets'], null, 'attribute');
        $names = (array)($p['facets'] ?? []);
        $this->facets = in_array('*', $names, true) ? $known : array_intersect_key($known, array_flip(array_filter($names, 'is_string')));
        $clauses = [];
        foreach (['facetFilters','numericFilters'] as $type) {
            $groups = $p[$type] ?? [];
            if (is_string($groups)) $groups = [$groups];
            if (!is_array($groups)) throw new InvalidArgumentException("$type must be an array");
            foreach ($groups as $group) {
                $terms = [];
                foreach (is_array($group) ? $group : [$group] as $term) {
                    if (!is_string($term)) throw new InvalidArgumentException('filter must be a string');
                    $terms[] = $type === 'facetFilters' ? $this->facet($term, $known) : $this->numeric($term, $known);
                }
                if ($terms) $clauses[] = '('.implode(' OR ', $terms).')';
            }
        }
        $this->where = implode(' AND ', $clauses);
    }

    private static function integer(mixed $value, int $min, int $max, int $default): int
    {
        return is_scalar($value) && preg_match('/^\s*[+-]?\d+/', (string)$value, $m)
            ? min($max, max($min, (int)$m[0])) : $default;
    }

    private function facet(string $term, array $known): string
    {
        $negative = str_starts_with($term, '-');
        if ($negative || str_starts_with($term, '\\-')) $term = substr($term, 1);
        [$name, $value] = array_pad(explode(':', $term, 2), 2, null);
        $f = $known[$name] ?? throw new InvalidArgumentException("$name is not a facet");
        if ($value === null) throw new InvalidArgumentException('malformed facet filter');
        if ($f['type'] === 'range' && !is_numeric($value)) throw new InvalidArgumentException('invalid numeric facet value');
        $column = 'd."'.$name.'"';
        if ($f['multiValued']) {
            if (!$f['native']) {
                $this->bindings[] = $f['separator'];
                $column = "string_split($column, ?)";
            }
            $sql = "list_contains($column, ?)";
        } else {
            $sql = "$column = ?";
        }
        $this->bindings[] = $value;
        return $negative ? "NOT coalesce($sql, false)" : $sql;
    }

    private function numeric(string $term, array $known): string
    {
        if (preg_match('/^\s*(\w+)\s*(<=|>=|!=|=|<|>)\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*$/iD', $term, $m)) {
            $sql = $m[2].' ?';
            $this->bindings[] = $m[3];
        } elseif (preg_match('/^\s*(\w+)\s*:\s*(-?\d+(?:\.\d+)?)\s+TO\s+(-?\d+(?:\.\d+)?)\s*$/D', $term, $m)) {
            $sql = 'BETWEEN ? AND ?';
            array_push($this->bindings, $m[2], $m[3]);
        } else {
            throw new InvalidArgumentException('malformed numeric filter');
        }
        if (($known[$m[1]]['type'] ?? null) !== 'range') throw new InvalidArgumentException('not a numeric facet');
        return 'd."'.$m[1].'" '.$sql;
    }

    public static function like(string $s): string
    {
        return addcslashes($s, '\\%_');
    }
}
