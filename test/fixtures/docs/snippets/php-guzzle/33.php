<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/invoices?status=open&limit=5', [
  'headers' => [
    'Accept' => 'application/json',
    'User-Agent' => 'docs-example/1.0',
  ],
]);

echo $response->getBody();
