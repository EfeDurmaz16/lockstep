<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/locale', [
  'body' => 'city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich',
  'headers' => [
    'Content-Type' => 'application/x-www-form-urlencoded',
  ],
]);

echo $response->getBody();
