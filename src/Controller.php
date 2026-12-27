<?php
namespace App;

use InvalidArgumentException;
use JsonException;
use Symfony\Component\HttpFoundation\{JsonResponse, RedirectResponse, Request, Response};
use Symfony\Component\Routing\Attribute\Route;
use Symfony\Contracts\Cache\CacheInterface;
use Twig\Environment;

final readonly class Controller
{
    /** @param string $engine the engine used when a request names none: duckdb, edge or standalone */
    public function __construct(private string $engine, private string $edgeDsn, private string $browserIndexUrl, private CacheInterface $cache)
    {
        if (!in_array($engine, $this->engines(), true)) {
            throw new \LogicException('SEARCH_ENGINE must be duckdb, or edge or standalone with EDGE_SEARCH_DSN set.');
        }
    }

    private function engines(): array
    {
        return $this->edgeDsn === '' ? ['duckdb'] : ['duckdb', 'edge', 'standalone'];
    }

    #[Route('/', name: 'home', methods: ['GET'])]
    public function home(Request $request, Environment $twig): Response
    {
        // Search used to live here, and InstantSearch keeps its state in the query string.
        if ($request->query->has('movies')) return new RedirectResponse('/search?'.$request->getQueryString());
        $read = static fn(string $file) => json_decode(file_get_contents(dirname(__DIR__).'/config/'.$file), true, flags: JSON_THROW_ON_ERROR);
        return new Response($twig->render('home.html.twig', [
            'methods' => $read('methods.json'), 'speeds' => $read('methods-speed.json'),
            'records' => $read('snapshot.json')['totalRecords'], 'engines' => $this->engines(),
            'browserIndex' => $this->browserIndexUrl !== '',
        ]));
    }

    /** PHP only delivers this page: the visitor's browser reads the index files and does the searching. */
    #[Route('/browser', name: 'browser', methods: ['GET'])]
    public function browser(Environment $twig): Response
    {
        if ($this->browserIndexUrl === '') return new Response('The browser search is not set up on this server.', 404, ['Content-Type' => 'text/plain']);
        return new Response($twig->render('browser.html.twig', [
            'index_url' => $this->browserIndexUrl,
            'records' => json_decode(file_get_contents(dirname(__DIR__).'/config/snapshot.json'), true, flags: JSON_THROW_ON_ERROR)['totalRecords'],
            'genres' => ['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History',
                'Horror', 'Music', 'Mystery', 'Romance', 'Science Fiction', 'TV Movie', 'Thriller', 'War', 'Western'],
            'languages' => ['en' => 'English', 'fr' => 'French', 'es' => 'Spanish', 'ja' => 'Japanese', 'de' => 'German', 'pt' => 'Portuguese',
                'zh' => 'Chinese', 'ru' => 'Russian', 'it' => 'Italian', 'ko' => 'Korean', 'hi' => 'Hindi', 'ar' => 'Arabic', 'nl' => 'Dutch', 'sv' => 'Swedish'],
        ]));
    }

    #[Route('/search', name: 'search', methods: ['GET'])]
    public function searchPage(Environment $twig): Response
    {
        return new Response($twig->render('search.html.twig', ['engine' => $this->engine, 'engines' => $this->engines()]));
    }

    #[Route('/movie/{id}', requirements: ['id' => '\d+'], methods: ['GET'])]
    public function movie(string $id): Response
    {
        return new RedirectResponse('https://tmdb.survos.com/movie/'.$id);
    }

    #[Route('/health', methods: ['GET'])]
    public function health(): JsonResponse
    {
        $start = hrtime(true);
        $snapshot = new Snapshot();
        $memory = memory_get_usage(true);
        $rss = getrusage()['ru_maxrss'] * (PHP_OS_FAMILY === 'Darwin' ? 1 : 1024);
        $total = Snapshot::ms($start);
        return new JsonResponse([
            'status' => 'ok', 'database' => basename($snapshot->path), 'storage' => 'local disk',
            'records' => $snapshot->schema['totalRecords'],
            'uptimeS' => null,
            'startup' => ['openMs' => $snapshot->openMs, 'introspectionMs' => $snapshot->schema['introspectionMs'], 'totalMs' => $total],
            'pool' => ['size' => 1, 'active' => 1, 'idle' => 0, 'waiting' => null, 'completed' => null],
            'memoryMB' => ['rss' => round($rss / 1e6, 1), 'heapUsed' => round($memory / 1e6, 1), 'external' => null],
            'versions' => ['php' => PHP_VERSION, 'symfony' => Kernel::VERSION, 'pdo_duckdb' => phpversion('pdo_duckdb'),
                'duckdb' => $snapshot->db->query('SELECT version()')->fetchColumn()],
        ], headers: ['Cache-Control' => 'no-store']);
    }

    #[Route('/api/schema', methods: ['GET'])]
    public function schema(): JsonResponse
    {
        // The page asks for this before every visit; keep it from opening DuckDB each time.
        $file = getenv('DB_PATH') ?: ($_SERVER['DB_PATH'] ?? '');
        $schema = $this->cache->get('schema-'.md5($file.(@filemtime($file) ?: '')), static fn() => (new Snapshot())->schema);
        return new JsonResponse($schema, headers: ['Cache-Control' => 'public, max-age=300']);
    }

    #[Route('/api/search', methods: ['POST'])]
    public function search(Request $request): Response
    {
        if (strlen($request->getContent()) > 262144) {
            return new JsonResponse(['error' => 'request body too large'], 413);
        }
        try {
            $body = json_decode($request->getContent(), flags: JSON_THROW_ON_ERROR);
            $requests = $body->requests ?? null;
            if (!is_array($requests) || !$requests || count($requests) > 50) {
                throw new InvalidArgumentException('requests must contain 1 to 50 objects');
            }
            $start = hrtime(true);
            $engine = $request->query->getString('engine') ?: $this->engine;
            if (!in_array($engine, $this->engines(), true)) throw new InvalidArgumentException('unknown search engine');
            $search = new Search($engine === 'duckdb' ? null : new EdgeSearch($this->edgeDsn, $engine === 'standalone'));
            $results = $search->batch($requests);
            $db = Snapshot::ms($start);
            $serialize = hrtime(true);
            $json = json_encode(['results' => $results], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            $ms = Snapshot::ms($serialize);
            return new JsonResponse($json, headers: [
                'Server-Timing' => "db;dur=$db, serialize;dur=$ms", 'X-Search-Db-Ms' => $db, 'X-Search-Serialize-Ms' => $ms,
            ], json: true);
        } catch (JsonException|InvalidArgumentException $e) {
            return new JsonResponse(['error' => $e->getMessage()], 400);
        } catch (EdgeSearchUnavailable $e) {
            error_log($e->getPrevious()->getMessage());
            return new JsonResponse(['error' => $e->getMessage()], 503);
        } catch (\Throwable $e) {
            error_log($e->getMessage());
            return new JsonResponse(['error' => 'internal error'], 500);
        }
    }
}
