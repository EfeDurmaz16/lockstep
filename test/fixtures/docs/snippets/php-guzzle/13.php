<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('DELETE', 'https://api.example.com/v1/batch', [
  'body' => '{"ids":["a","b","c"]}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
