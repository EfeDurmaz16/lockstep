<?php
// Source: https://github.com/GetResponse/getresponse-api-php at 58f13c201902153b0d48a3111470e1062daa3d48,
// src/GetResponseAPI3.class.php. Lines 12-16, 37-44, 61-64, 98-101, 194-197, 339-340, 350-354and 372-382 copied, the closing lines added;
// docblocks, headers and the error branch are cut. License: MIT (composer.json).
class GetResponse
{

    private $api_key;
    private $api_url = 'https://api.getresponse.com/v3';
    private $timeout = 8;

    public function __construct($api_key, $api_url = null)
    {
        $this->api_key = $api_key;

        if (!empty($api_url)) {
            $this->api_url = $api_url;
        }
    }

    public function accounts()
    {
        return $this->call('accounts');
    }

    public function createCampaign($params)
    {
        return $this->call('campaigns', 'POST', $params);
    }

    public function deleteContactsSearch($id)
    {
        return $this->call('search-contacts/' . $id, 'DELETE');
    }

    private function call($api_method = null, $http_method = 'GET', $params = array())
    {
        $params = json_encode($params);
        $url = $this->api_url . '/' . $api_method;

        $options = array(
            CURLOPT_URL => $url,
        );

        if ($http_method == 'POST') {
            $options[CURLOPT_POST] = 1;
            $options[CURLOPT_POSTFIELDS] = $params;
        } else if ($http_method == 'DELETE') {
            $options[CURLOPT_CUSTOMREQUEST] = 'DELETE';
        }

        $curl = curl_init();
        curl_setopt_array($curl, $options);

        $response = json_decode(curl_exec($curl));
        return $response;
    }
}
