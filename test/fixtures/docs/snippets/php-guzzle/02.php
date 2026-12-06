<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/customers?limit=10&starting_after=cus_1', [
  'headers' => [
    'Accept' => 'application/json',
    'Authorization' => 'Bearer sk_test_123',
  ],
]);

echo $response->getBody();
