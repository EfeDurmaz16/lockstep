<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('GET', 'https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de', [
  'headers' => [
    'Accept' => 'application/json',
  ],
]);

echo $response->getBody();
