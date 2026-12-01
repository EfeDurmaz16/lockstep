<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/contacts', [
  'body' => '{"first-name":"Ada","has space":true,"class":"x","default":1}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
