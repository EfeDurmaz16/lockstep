# File generated from our OpenAPI spec by Castiron. See CONTRIBUTING.md for details.
# Excerpt of openai/openai-python at f56a67f1f0c844135261ece304a90d2ec2571d4b, Apache-2.0 license.
# src/openai/resources/files.py lines 9, 17, 39, 63-66, 75, 141-145, 194-197, 207 and 234-236 (the
# calls closed here with ")").
import httpx2

from .._resource import SyncAPIResource


class Files(SyncAPIResource):
    def create(
        self,
        *,
        file: FileTypes,
    ) -> FileObject:
        extra_headers = {"Content-Type": "multipart/form-data", **(extra_headers or {})}
        return self._post(
            "/files",
            body=maybe_transform(body, file_create_params.FileCreateParams),
            files=files,
        )

    def list(
        self,
        *,
        after: str | Omit = omit,
    ) -> SyncCursorPage[FileObject]:
        return self._get_api_list(
            "/files",
            page=SyncCursorPage[FileObject],
        )
