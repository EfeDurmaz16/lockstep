# Excerpt of resend/resend-python@11cb1ee50a26301182b752f10a88ce029a4e42e8 (MIT License, Copyright (c) 2022 Derich Pacheco),
# resend/__init__.py lines 1-2 and the emails imports; bodies cut. "Client = Emails" is written for this test.
import os

from .emails._emails import Emails
from .emails._email import Email

api_key = os.environ.get("RESEND_API_KEY")
Client = Emails
