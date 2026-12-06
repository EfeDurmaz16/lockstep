<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.acme.dev:8443/v2/status', [
  'headers' => [
    'Accept' => 'application/json',
  ],
]);

echo $response->getBody();
