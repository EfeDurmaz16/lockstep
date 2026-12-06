<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('PATCH', 'https://api.example.com/v1/customers/cus_123', [
  'body' => '{"email":"new@example.com"}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
