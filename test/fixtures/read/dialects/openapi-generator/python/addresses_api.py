# Source: https://github.com/lob/lob-python at fd29e18a87074cdc84c2c3f0888c2d8917263f7a, lob_python/api/addresses_api.py
# Lines 35, 42-56, 96-108, 96-97 copied verbatim (the params_map of each endpoint left out). License: MIT.
class AddressesApi(object):
    def __init__(self, api_client=None):
        if api_client is None:
            api_client = ApiClient()
        self.api_client = api_client
        self.create_endpoint = _Endpoint(
            settings={
                'response_type': (Address,),
                'auth': [
                    'basicAuth'
                ],
                'endpoint_path': '/addresses',
                'operation_id': 'create',
                'http_method': 'POST',
                'servers': None,
            },
            api_client=api_client
        )
        self.delete_endpoint = _Endpoint(
            settings={
                'response_type': (AddressDeletion,),
                'auth': [
                    'basicAuth'
                ],
                'endpoint_path': '/addresses/{adr_id}',
                'operation_id': 'delete',
                'http_method': 'DELETE',
                'servers': None,
            },
            api_client=api_client
        )
