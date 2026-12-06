<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/profiles', [
  'body' => '{"handle":"ada","age":36,"admin":false,"score":0.5,"tags":["math","poetry"],"address":{"city":"London","zip":"W1"},"bio":"","spouse":null,"langs":[{"code":"en"}],"rank":-1}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
