<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v2/orders/ord_9/items', [
  'body' => '{"sku":"X","quantity":1,"options":{"gift":true}}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
