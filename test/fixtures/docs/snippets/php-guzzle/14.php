<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('HEAD', 'https://api.example.com/v1/files/file_1', [
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
  ],
]);

echo $response->getBody();
