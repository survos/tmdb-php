<?php
// Synthetic, external and ephemeral. Keep the shipped release profile unmodified.
$profile = json_decode(file_get_contents($argv[1]), true, flags: JSON_THROW_ON_ERROR);
$embedding = $profile['embedding'];
$source = $embedding['dataset'];
$db = new PDO('duckdb:'.getenv('DB_PATH'));
$db->exec("CREATE TABLE _dataset(code VARCHAR, metadata VARCHAR, built_at TIMESTAMP)");
$db->exec("CREATE TABLE _embeddings(model_digest VARCHAR, built_at TIMESTAMP)");
$db->prepare("INSERT INTO _dataset VALUES (?, ?, TIMESTAMP '2026-01-01')")->execute([
    $source['code'], json_encode($source['metadata'], JSON_THROW_ON_ERROR),
]);
$db->prepare("INSERT INTO _embeddings VALUES (?, TIMESTAMP '2026-01-01')")->execute([$embedding['digest']]);
$cols = [];
foreach ($profile['columns'] as $column) {
    // Omit the unused vector payload from this lexical fixture.
    if ($column['name'] !== 'embedding') {
        $cols[] = '"'.$column['name'].'" '.$column['type'];
    }
}
$db->exec('CREATE TABLE movies ('.implode(', ', $cols).')');
$db->exec("INSERT INTO movies(id,title,genres,popularity,year,original_language) VALUES
    (1,'Moonrise Alpha','Drama',10,1990,'en'),
    (2,'Moonrise Beta','Comedy, Drama',20,1991,'en'),
    (3,'Moonrise Gamma','Comedy',30,1992,'en')");
// Repeated filler compresses well and exercises the real count check.
$db->exec("INSERT INTO movies(id,title,popularity) SELECT i,'Background',0 FROM range(4, ".($profile['totalRecords'] + 1).") t(i)");
