<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/me', [
  'headers' => [
    'Authorization' => 'Basic dXNlcjpwYXNz',
  ],
]);

echo $response->getBody();
