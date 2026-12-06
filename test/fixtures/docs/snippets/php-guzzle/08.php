<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/notes', [
  'body' => '{"text":"café 日本 🚀","lang":"fr"}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
