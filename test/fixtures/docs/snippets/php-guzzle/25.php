<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('PATCH', 'https://api.example.com/v1/documents/doc_1', [
  'body' => '{"title":"New"}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'If-Match' => '"etag-1"',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
