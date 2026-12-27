<?php

namespace App;

use Symfony\Contracts\HttpClient\HttpClientInterface;

final readonly class CatalogChat
{
    public function __construct(
        private HttpClientInterface $httpClient,
        private HttpClientInterface $mistralClient,
        public string $provider,
        private string $model,
        private string $ollamaUrl,
    ) {
    }

    /** @param list<array{role: string, content: string}> $messages */
    public function answer(array $messages): ?string
    {
        if ('mistral' === $this->provider) {
            $result = $this->mistralClient->request('POST', 'chat/completions', ['json' => [
                'model' => $this->model ?: 'ministral-8b-latest',
                'messages' => $messages,
                'max_tokens' => 384,
            ]])->toArray();
            $answer = $result['choices'][0]['message']['content'] ?? null;
        } elseif ('ollama' === $this->provider) {
            $response = $this->httpClient->request('POST', rtrim($this->ollamaUrl, '/').'/api/chat', [
                'max_duration' => 50,
                'json' => [
                    'model' => $this->model ?: 'gpt-oss:20b',
                    'think' => 'low',
                    'stream' => false,
                    'messages' => $messages,
                ],
            ]);
            if (404 === $response->getStatusCode()) {
                return null;
            }
            $answer = $response->toArray()['message']['content'] ?? null;
        } else {
            throw new \InvalidArgumentException('CHAT_PROVIDER must be ollama or mistral.');
        }

        if (!is_string($answer) || '' === trim($answer)) {
            throw new \RuntimeException('Empty chat model response.');
        }

        return $answer;
    }
}
