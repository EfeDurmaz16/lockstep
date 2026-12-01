<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/notes', [
  'body' => '{"text":"She said \\"hi\\"\\nthen left\\ttab","path":"C:\\\\Users\\\\ada"}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
