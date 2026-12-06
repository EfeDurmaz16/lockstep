<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/orders', [
  'body' => '{"customer":"cus_123","items":[{"sku":"A-1","quantity":2},{"sku":"B-2","quantity":1}],"paid":false,"note":null,"total":1999}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
