<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/me', [
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Accept' => 'application/json',
    'Accept-Language' => 'en-US',
    'X-Api-Version' => '2024-01-01',
    'Cache-Control' => 'no-cache',
  ],
]);

echo $response->getBody();
