<?php
namespace App;

use RuntimeException;
use Symfony\Component\HttpClient\HttpClient;

final class MovieModel
{
    public function candidates(Snapshot $snapshot, string $name, string $query): void
    {
        $e = $snapshot->schema['embedding'];
        $url = ($_SERVER['OLLAMA_URL'] ?? getenv('OLLAMA_URL')) ?: 'http://127.0.0.1:11434';
        if ($url === 'off') throw new \InvalidArgumentException('semantic search is not available (no embedding model configured)');
        $client = HttpClient::createForBaseUri(rtrim($url, '/').'/', ['max_duration' => 30]);
        $models = $client->request('GET', 'api/tags')->toArray()['models'];
        if (!array_any($models, fn($m) => $m['name'] === $e['model'] && $m['digest'] === $e['digest'])) {
            throw new RuntimeException('Embedding model does not match snapshot');
        }
        $vector = $client->request('POST', 'api/embed', ['json' => [
            'model' => $e['model'], 'input' => str_replace('{q}', trim($query), $e['queryFormat']), 'truncate' => false,
        ]])->toArray()['embeddings'][0] ?? [];
        if (count($vector) !== $e['dimensions'] || !array_all($vector, fn($v) => is_numeric($v) && is_finite((float)$v))) {
            throw new RuntimeException('Invalid query embedding');
        }
        $distance = [];
        $params = [json_encode($vector, JSON_THROW_ON_ERROR)];
        foreach (array_chunk($vector, 64) as $word => $chunk) {
            $bits = 0;
            foreach ($chunk as $i => $v) if ($v > 0) $bits |= 1 << $i;
            $distance[] = "bit_count(xor(b.b$word, ?::UBIGINT))";
            $params[] = sprintf('0x%016x', $bits);
        }
        $limit = (int)$e['semanticCandidates'];
        $dims = (int)$e['dimensions'];
        $snapshot->rows("CREATE TEMP TABLE $name AS SELECT m.rowid AS rid, array_cosine_similarity(m.embedding, ?::FLOAT[$dims]) AS score
            FROM movies m WHERE m.id IN (SELECT b.id FROM embedding_bits b ORDER BY ".implode(' + ', $distance).", b.id LIMIT $limit)
            ORDER BY score DESC LIMIT $limit", $params);
    }
}
