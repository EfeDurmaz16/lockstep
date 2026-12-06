<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/customers/cus_123', [
  'headers' => [
    'X-Request-Id' => 'req-42',
  ],
]);

echo $response->getBody();
