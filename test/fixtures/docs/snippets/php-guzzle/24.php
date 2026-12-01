<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('PUT', 'https://api.example.com/v1/settings', [
  'body' => 'theme=dark&notify=true',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/x-www-form-urlencoded',
  ],
]);

echo $response->getBody();
