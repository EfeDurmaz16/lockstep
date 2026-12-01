<?php

$client = new \GuzzleHttp\Client();

$response = $client->request('HEAD', 'https://api.example.com/v1/health?verbose=1');

echo $response->getBody();
