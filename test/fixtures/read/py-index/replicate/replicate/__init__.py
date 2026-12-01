# Excerpt of replicate/replicate-python@d2956ff9c3e26ef434bc839cc5c87a50c49dfe20 (Apache License 2.0),
# replicate/__init__.py: the client import and the default client; the rest cut.
from replicate.client import Client

default_client = Client()
run = default_client.run
