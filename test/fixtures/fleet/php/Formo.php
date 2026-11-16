<?php

class Formo {
    private $apiKey;
    private $http;

    private function executeHttpRequest($path, $method, $params = []) {
        $path = "{$path}.json";
        return curl_exec($this->prepare($path, $method, $params));
    }

    private function executeGetRequest($url, $params = []) {
        return $this->executeHttpRequest($url, 'GET', $params);
    }

    private function executePostRequest($url, $params) {
        return $this->executeHttpRequest($url, 'POST', $params);
    }

    public function getUser() {
        return $this->executeGetRequest('user');
    }

    # Offset and limit are query parameters.
    public function getForms($offset = 0, $limit = 0) {
        $params = array('offset' => $offset, 'limit' => $limit);
        return $this->executeGetRequest('user/forms', $params);
    }

    public function getHistory() {
        return $this->executeGetRequest('user/history');
    }

    public function logoutUser() {
        return $this->executeGetRequest('user/logout');
    }

    public function getForm($formID) {
        return $this->executeGetRequest("form/{$formID}");
    }

    public function getFormQuestions($formID) {
        return $this->executeGetRequest("form/" . $formID . "/questions");
    }

    public function createFormWebhook($formID, $webhookURL) {
        return $this->executePostRequest("form/$formID/webhooks", ['webhookURL' => $webhookURL]);
    }

    /* Guzzle style: verb first, options array with the JSON body. */
    public function renameForm($formID, $title) {
        return $this->http->request('PUT', sprintf('/form/%s/title', $formID), ['json' => ['title' => $title]]);
    }

    public function option($options) {
        // Not HTTP: an array helper.
        return $options->get('timeout');
    }
}
