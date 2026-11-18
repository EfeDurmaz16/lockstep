<?php
// Source: https://github.com/Dwolla/dwolla-php at 48f6131c69cf06982910718f3437cb1bc7e0a461, src/Accounts.php
// Lines 16-17, 68-82 copied verbatim; the closing lines are added. License: MIT (composer.json).
class Accounts
{
    public function get(string $id, ?Options $options = null): Operations\GetAccountResponse
    {
        $request = new Operations\GetAccountRequest(
            id: $id,
        );
        $baseUrl = $this->sdkConfiguration->getTemplatedServerUrl();
        $url = Utils\Utils::generateUrl($baseUrl, '/accounts/{id}', Operations\GetAccountRequest::class, $request);
        $urlOverride = null;
        $httpOptions = ['http_errors' => false];
        $httpOptions['headers']['Accept'] = 'application/vnd.dwolla.v1.hal+json';
        $httpOptions['headers']['user-agent'] = $this->sdkConfiguration->userAgent;
        $httpRequest = new \GuzzleHttp\Psr7\Request('GET', $url);
        $hookContext = new HookContext($this->sdkConfiguration, $baseUrl, 'getAccount', [], $this->sdkConfiguration->securitySource);
        $httpRequest = $this->sdkConfiguration->hooks->beforeRequest(new Hooks\BeforeRequestContext($hookContext), $httpRequest);
        $httpOptions = Utils\Utils::convertHeadersToOptions($httpRequest, $httpOptions);
    }
}
