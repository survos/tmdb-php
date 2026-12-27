<?php
namespace App;

use PDO;
use RuntimeException;

final class Snapshot
{
    public readonly PDO $db;
    public readonly string $path;
    public readonly array $schema;
    public readonly float $openMs;

    public function __construct()
    {
        $this->path = ($_SERVER['DB_PATH'] ?? getenv('DB_PATH')) ?: '/data/movies-2026.v2.duckdb';
        if (!is_file($this->path)) {
            throw new RuntimeException('Missing TMDB snapshot');
        }
        $start = hrtime(true);
        $this->db = new PDO('duckdb:'.$this->path, options: [
            PDO::DUCKDB_ATTR_CONFIG => [
                'access_mode' => 'READ_ONLY',
                'threads' => getenv('DUCKDB_THREADS') ?: '4',
                'memory_limit' => getenv('DUCKDB_MEMORY_LIMIT') ?: '1GB',
                'max_execution_time' => '15000',
                'enable_external_access' => 'false',
                'autoinstall_known_extensions' => 'false',
                'autoload_known_extensions' => 'false',
            ],
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $this->openMs = self::ms($start);
        $this->db->exec('SET lock_configuration = true');

        // The reference app profiles the entire immutable corpus once. Ship its profile
        // with the release and check the source identity against the mounted v2 file.
        $schema = self::profile();
        $identity = $this->rows('SELECT d.code, d.metadata::VARCHAR AS metadata, epoch_us(d.built_at) // 1000 AS dataset_ms,
            e.model_digest, epoch_us(e.built_at) // 1000 AS embedding_ms, (SELECT count(*) FROM movies) AS n
            FROM _dataset d CROSS JOIN _embeddings e');
        $row = $identity[0] ?? [];
        $source = $schema['embedding']['dataset'];
        if (count($identity) !== 1 || $row['code'] !== $source['code'] ||
            json_decode($row['metadata'], true) !== $source['metadata'] ||
            $row['model_digest'] !== $schema['embedding']['digest'] || $row['n'] !== $schema['totalRecords']) {
            throw new RuntimeException('Snapshot differs from the profiled TMDB release');
        }
        $schema['database'] = basename($this->path);
        $schema['embedding']['builtAt'] = self::iso($row['embedding_ms']);
        $schema['embedding']['dataset']['built_at'] = self::iso($row['dataset_ms']);
        $this->schema = $schema;
    }

    /** The shipped profile of the release, without opening the file. */
    public static function profile(): array
    {
        $read = static fn(string $file) => json_decode(file_get_contents(dirname(__DIR__).$file), true, flags: JSON_THROW_ON_ERROR);
        $schema = $read('/config/snapshot.json');
        $config = $read('/dataset.json');
        foreach (['dataset', 'searchableAttributes', 'displayAttributes', 'hitsPerPage', 'primaryKey', 'titleAttribute', 'image'] as $key) {
            $schema[$key] = $config[$key];
        }
        return $schema;
    }

    public static function ms(int $start): float
    {
        return round((hrtime(true) - $start) / 1e6, 2);
    }

    private static function iso(int $ms): string
    {
        return gmdate('Y-m-d\TH:i:s', intdiv($ms, 1000)).sprintf('.%03dZ', $ms % 1000);
    }

    public function rows(string $sql, array $params = []): array
    {
        $stmt = $this->db->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }
}
