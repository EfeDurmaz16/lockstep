// Excerpt of ory/client-dotnet at a6fdac72259b2240997e38e8d8b5caa6f6ad583d, Apache-2.0 license.
// src/Ory.Client/Api/ApiKeysApi.cs lines 21, 28, 1177-1178, 1194, 1951-1972, 1989-1993; closing braces added.
using System.Net.Http;
namespace Ory.Client.Api
{
    public sealed partial class ApiKeysApi : IApiKeysApi
    {
        public HttpClient HttpClient { get; }

        public async Task<IAdminDeleteImportedApiKeyApiResponse> AdminDeleteImportedApiKeyAsync(string keyId, System.Threading.CancellationToken cancellationToken = default)
        {
            UriBuilder uriBuilderLocalVar = new UriBuilder();

            try
            {
                ValidateAdminDeleteImportedApiKey(keyId);

                FormatAdminDeleteImportedApiKey(ref keyId);

                using (HttpRequestMessage httpRequestMessageLocalVar = new HttpRequestMessage())
                {
                    uriBuilderLocalVar.Host = HttpClient.BaseAddress!.Host;
                    uriBuilderLocalVar.Port = HttpClient.BaseAddress.Port;
                    uriBuilderLocalVar.Scheme = HttpClient.BaseAddress.Scheme;
                    uriBuilderLocalVar.Path = HttpClient.BaseAddress.AbsolutePath == "/"
                        ? "/v2alpha1/admin/importedApiKeys/{key_id}"
                        : string.Concat(HttpClient.BaseAddress.AbsolutePath.TrimEnd('/'), "/v2alpha1/admin/importedApiKeys/{key_id}");
                    uriBuilderLocalVar.Path = uriBuilderLocalVar.Path.Replace("%7Bkey_id%7D", Uri.EscapeDataString(keyId.ToString()));

                    List<TokenBase> tokenBaseLocalVars = new List<TokenBase>();
                    httpRequestMessageLocalVar.RequestUri = uriBuilderLocalVar.Uri;
                    httpRequestMessageLocalVar.Method = HttpMethod.Delete;

                    DateTime requestedAtLocalVar = DateTime.UtcNow;

                    using (HttpResponseMessage httpResponseMessageLocalVar = await HttpClient.SendAsync(httpRequestMessageLocalVar, cancellationToken).ConfigureAwait(false))
                    {
                    }
                }
            }
            catch (Exception e)
            {
                throw;
            }
        }
    }
}
