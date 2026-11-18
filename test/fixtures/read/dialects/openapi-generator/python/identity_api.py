# Source: https://github.com/ory/client-python at 350faa55bd5b9318b13f75ae95b9c113fccf3ced, ory_client/api/identity_api.py
# Lines 45, 261-270, 318-337 copied verbatim. License: Apache-2.0.
class IdentityApi:
    def _batch_patch_identities_serialize(
        self,
        patch_identities_body,
        _request_auth,
        _content_type,
        _headers,
        _host_index,
    ) -> RequestSerialized:

        _host = None
        ]

        return self.api_client.param_serialize(
            method='PATCH',
            resource_path='/admin/identities',
            path_params=_path_params,
            query_params=_query_params,
            header_params=_header_params,
            body=_body_params,
            post_params=_form_params,
            files=_files,
            auth_settings=_auth_settings,
            collection_formats=_collection_formats,
            _host=_host,
            _request_auth=_request_auth
        )




