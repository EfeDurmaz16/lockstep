<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('POST', 'https://api.example.com/v1/webhooks', [
  'body' => '{"url":"https://hooks.example.com/x?a=1&b=2","html":"</script><b>hi</b>"}',
  'headers' => [
    'Authorization' => 'Bearer sk_test_123',
    'Content-Type' => 'application/json',
  ],
]);

echo $response->getBody();
