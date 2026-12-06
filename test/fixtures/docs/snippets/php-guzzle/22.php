<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/files/a%20b.txt', [
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
  ],
]);

echo $response->getBody();
