<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/measurements', [
  'body' => '{"value":3.14,"delta":-2,"zero":0,"big":15000000000}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
