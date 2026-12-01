// Excerpt of weaviate/csharp-client at 18ecbbd4ebeacbcb09b8b0e189d9624d67082e65, BSD-3-Clause license.
// src/Weaviate.Client/Rest/Endpoints.cs lines 1, 6-7, 13 and 20-33; closing brace added.
namespace Weaviate.Client.Rest;
internal static partial class WeaviateEndpoints
{
    internal static string Alias(string aliasName) => $"aliases/{aliasName}";
    internal static string Aliases(string? collectionName = null)
    {
        var path = $"aliases";
        var query = System.Web.HttpUtility.ParseQueryString(string.Empty);
        if (collectionName is not null)
        {
            query["class"] = collectionName;
        }
        if (query.Count > 0)
        {
            path += $"?{query}";
        }
        return path;
    }
}
