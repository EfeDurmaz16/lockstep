<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/deep', [
  'body' => '{"a":{"b":{"c":{"d":"deep"}}},"list":[[1,2],[3]]}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
