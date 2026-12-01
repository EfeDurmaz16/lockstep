<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('DELETE', 'https://api.example.com/v1/customers/cus_123', [
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
  ],
]);

echo $response->getBody();
