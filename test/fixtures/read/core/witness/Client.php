<?php
// Synthetic. "/v1/php/comment" must not be indexed.
# "/v1/php/hash" either.
class Client
{
    public function get($id)
    {
        return $this->request('GET', "/contacts/$id/lists");
    }

    public function other($id)
    {
        return $this->request('GET', "/contacts/{$id}/notes");
    }
}
