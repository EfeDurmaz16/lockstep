<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('PUT', 'https://api.example.com/v1/customers/cus_9', [
  'body' => '{"name":"Grace"}',
  'headers' => [
    'Idempotency-Key' => 'idem-123',
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
