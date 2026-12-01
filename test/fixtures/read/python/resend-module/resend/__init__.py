# Excerpt of resend/resend-python at 11cb1ee50a26301182b752f10a88ce029a4e42e8 (2.54.0), MIT license.
# resend/__init__.py lines 1, 28, 55, 150, 158 and 159: classmethod resources, a transport class and the
# module attributes a user sets.
import os

from .contacts._contacts import Contacts
from .http_client_requests import RequestsClient

default_http_client: ResendHTTPClient = RequestsClient()

api_key = os.environ.get("RESEND_API_KEY")
api_url = os.environ.get("RESEND_API_URL", "https://api.resend.com")
