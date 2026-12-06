<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/templates', [
  'body' => '{"body":"Hello {{name}}, it\'s ${amount} #{x}","price":"$5"}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
