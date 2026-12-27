<?php

return [
    '@edge-search/core' => ['version' => '0.5.4'],
    '@edge-search/segments' => ['version' => '0.5.4'],
    '@hotwired/stimulus' => ['path' => './assets/lib/stimulus.js'],
    '@symfony/stimulus-bundle' => ['path' => '@symfony/stimulus-bundle/loader.js'],
    'app' => ['path' => './assets/app.js', 'entrypoint' => true],
    'browser' => ['path' => './assets/browser.js', 'entrypoint' => true],
    'ask' => ['path' => './assets/ask.js', 'entrypoint' => true],
    'stemmer' => ['version' => '2.0.1'],
];
