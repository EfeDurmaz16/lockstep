# Excerpt of replicate/replicate-python@d2956ff9c3e26ef434bc839cc5c87a50c49dfe20 (Apache License 2.0),
# replicate/deployment.py lines 1-3, 129-135 and 246, 294-320; docstrings and bodies cut.
from typing import Any, Dict, Optional, TypedDict

from typing_extensions import Unpack

from replicate.resource import Namespace


class Deployments(Namespace):
    class CreateDeploymentParams(TypedDict):
        name: str
        min_instances: int

    def create(self, **params: Unpack[CreateDeploymentParams]) -> Dict[str, Any]:
        ...

    class UpdateDeploymentParams(TypedDict, total=False):
        version: str
        hardware: str

    def update(
        self,
        deployment_owner: str,
        deployment_name: str,
        **params: Unpack[UpdateDeploymentParams],
    ) -> Dict[str, Any]:
        ...
