<?php
namespace App;

final class Hit
{
    public static function format(array $row, SearchRequest $p): array
    {
        $id = ['objectID' => (string)$row['id']];
        if (($p->params['attributesToRetrieve'] ?? null) === []) return $id;
        $words = $p->sort['semantic'] ? [] : array_filter($p->tokens, fn($w) => mb_strlen($w) >= 3);
        $pre = $p->params['highlightPreTag'] ?? '<mark>';
        $post = $p->params['highlightPostTag'] ?? '</mark>';
        $escape = fn($v) => $pre === '<mark>' ? str_replace('&#039;', '&#39;', htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')) : $v;
        $highlight = static function (string $text) use ($words, $pre, $post, $escape) {
            $text = $escape($text);
            if (!$words) return ['value' => $text, 'matchLevel' => 'none', 'matchedWords' => []];
            $seen = [];
            $pattern = implode('|', array_map(fn($w) => preg_quote($escape($w), '~'), $words));
            $value = preg_replace_callback("~$pattern~iu", static function ($m) use (&$seen, $pre, $post) {
                $seen[] = mb_strtolower($m[0]);
                return $pre.$m[0].$post;
            }, $text);
            $seen = array_values(array_unique($seen));
            return ['value' => $value, 'matchLevel' => !$seen ? 'none' : (count($seen) >= count($words) ? 'full' : 'partial'),
                'matchedWords' => $seen, 'fullyHighlighted' => false];
        };
        $titles = [];
        foreach (['title', 'original_title'] as $name) {
            if (isset($row[$name])) $titles[$name] = $highlight($row[$name]);
        }
        $row['_highlightResult'] = (object)$titles;
        if (isset($row['overview'])) {
            $text = $row['overview'];
            $parts = preg_split('/\s+/u', $text);
            if (count($parts) > 80) {
                $start = 0;
                foreach ($parts as $i => $part) {
                    if (array_any($words, fn($w) => str_contains(mb_strtolower($part), $w))) {
                        $start = max(0, $i - 20);
                        break;
                    }
                }
                $text = ($start ? '… ' : '').implode(' ', array_slice($parts, $start, 40)).($start + 40 < count($parts) ? ' …' : '');
            }
            $row['_snippetResult'] = ['overview' => $highlight($text)];
        }
        return $id + $row;
    }
}
