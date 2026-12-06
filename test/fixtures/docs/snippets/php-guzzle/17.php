<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/messages', [
  'body' => 'hello world',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'text/plain',
  ],
]);

echo $response->getBody();
