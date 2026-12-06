<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/notes', [
  'body' => 'line one
line two',
  'headers' => [
    'Content-Type' => 'text/plain',
  ],
]);

echo $response->getBody();
