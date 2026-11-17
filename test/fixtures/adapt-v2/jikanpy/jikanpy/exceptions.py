# Trimmed from jikanpy 4.3.2 (MIT, see ../LICENSE) for lockstep adapt tests: docstrings and most
# endpoints removed, code otherwise as published.
from typing import Optional, Mapping, Any, Union

class JikanException(Exception):
    pass

class APIException(JikanException):

    def __init__(self, status_code: int, error_json: Optional[Mapping[str, Any]]=None, **relevant_params: Union[int, Optional[str]]):
        self.status_code = status_code
        self.error_json = error_json
        self.relevant_params = relevant_params
        super().__init__(self.status_code)

    def __str__(self) -> str:
        output = f'HTTP {self.status_code}'
        if self.error_json:
            error_str = ', '.join((f'{k}={v}' for (k, v) in self.error_json.items()))
            output += f' - {error_str}'
        if self.relevant_params:
            param_str = ', '.join((f'{k}={v}' for (k, v) in self.relevant_params.items()))
            output += f' for {param_str}'
        return output

    def __repr__(self) -> str:
        return f'APIException(status_code={self.status_code}, error_json={self.error_json}, relevant_params={self.relevant_params})'

class DeprecatedEndpoint(JikanException):
    pass
