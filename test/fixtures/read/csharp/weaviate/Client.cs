// Excerpt of weaviate/csharp-client at 18ecbbd4ebeacbcb09b8b0e189d9624d67082e65, BSD-3-Clause license.
// src/Weaviate.Client/Rest/Client.cs lines 4, 10-11 and 20; closing brace added.
namespace Weaviate.Client.Rest;
internal partial class WeaviateRestClient : IDisposable
{
    private readonly HttpClient _httpClient;
}
