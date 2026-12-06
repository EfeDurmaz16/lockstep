<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/search?q=hello+world&filter=a%26b%3Dc', [
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
  ],
]);

echo $response->getBody();
