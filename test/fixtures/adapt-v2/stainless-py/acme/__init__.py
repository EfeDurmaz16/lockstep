# Written for lockstep adapt tests in the shape Stainless generates (openai-python 2.x):
# resources behind @cached_property with function-local imports, @overload stubs, keyword-only
# parameters, path_template paths, maybe_transform bodies, and two classes named Completions.
from ._client import Acme, AsyncAcme


class _AmbiguousModuleClientUsageError(Exception):
    def __init__(self) -> None:
        super().__init__("instantiate a client")
