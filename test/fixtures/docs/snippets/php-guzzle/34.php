<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/carts', [
  'body' => '{"lines":[{"id":"l1","qty":1,"tags":["red","xl"]},{"id":"l2","qty":3,"tags":[]}]}',
  'headers' => [
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
