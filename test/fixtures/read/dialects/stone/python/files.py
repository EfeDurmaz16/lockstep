# Source: https://github.com/dropbox/dropbox-sdk-python at f2fa594ba54d14ec09238208eee7914c43271f1e, dropbox/files.py
# Lines 15366-15383, 15393-15401 copied verbatim. License: MIT.
alpha_get_metadata = bb.Route(
    "alpha/get_metadata",
    1,
    True,
    AlphaGetMetadataArg_validator,
    Metadata_validator,
    AlphaGetMetadataError_validator,
    {"auth": "user", "host": "api", "style": "rpc"},
)
alpha_upload = bb.Route(
    "alpha/upload",
    1,
    True,
    UploadArg_validator,
    FileMetadata_validator,
    UploadError_validator,
    {"auth": "user", "host": "content", "style": "upload"},
)
copy_v2 = bb.Route(
    "copy",
    2,
    False,
    RelocationArg_validator,
    RelocationResult_validator,
    RelocationError_validator,
    {"auth": "user", "host": "api", "style": "rpc"},
)
