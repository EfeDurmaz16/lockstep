// Excerpt of weaviate/csharp-client at 18ecbbd4ebeacbcb09b8b0e189d9624d67082e65, BSD-3-Clause license.
// src/Weaviate.Client/Rest/Alias.cs lines 1-10, 17-25, 51-62 and 87-95; returns and closing braces added.
using System.Net;
using System.Net.Http.Json;

namespace Weaviate.Client.Rest;

/// <summary>
/// The weaviate rest client class
/// </summary>
internal partial class WeaviateRestClient
{
    internal async Task<IEnumerable<Dto.Alias>> CollectionAliasesGet(
        string? collectionName,
        CancellationToken cancellationToken = default
    )
    {
        var response = await _httpClient.GetAsync(
            WeaviateEndpoints.Aliases(collectionName),
            cancellationToken
        );
        return null;
    }
    /// <returns>A task containing the dto alias</returns>
    internal async Task<Dto.Alias> CollectionAliasesPost(
        Dto.Alias data,
        CancellationToken cancellationToken = default
    )
    {
        var response = await _httpClient.PostAsJsonAsync(
            WeaviateEndpoints.Aliases(),
            data,
            options: RestJsonSerializerOptions,
            cancellationToken: cancellationToken
        );
        return null;
    }
    internal async Task<Dto.Alias?> AliasGet(
        string aliasName,
        CancellationToken cancellationToken = default
    )
    {
        var response = await _httpClient.GetAsync(
            WeaviateEndpoints.Alias(aliasName),
            cancellationToken
        );
        return null;
    }
}
