<?php
// Source: https://github.com/intercom/intercom-php at 97747bb186608a621f072ec3b76a5f55685cc037,
// src/Calls/Requests/ShowCallRecordingRequest.php (Fern). Lines 1-31 copied without docblocks; the setter is cut and the
// closing line added. License: MIT (composer.json).
namespace Intercom\Calls\Requests;

class ShowCallRecordingRequest
{
    private string $callId;

    public function __construct(
        array $values,
    ) {
        $this->callId = $values['callId'];
    }

    public function getCallId(): string
    {
        return $this->callId;
    }
}
