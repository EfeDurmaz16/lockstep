// Excerpt of resend/resend-dotnet at aa1721f49cd2558f8b471843075ab9e2c9680fdd, MIT license.
// src/Resend/ResendClient.Topics.cs lines 1-35, then src/Resend/ResendClient.cs lines 92-99 as one more member of the partial class.
using Microsoft.AspNetCore.WebUtilities;
using Resend.Payloads;
using System.Net.Http.Json;

namespace Resend;

public partial class ResendClient
{
    /// <inheritdoc />
    public Task<ResendResponse<PaginatedResult<Topic>>> TopicListAsync( PaginatedQuery? query = null, CancellationToken cancellationToken = default )
    {
        var baseUrl = "/topics";
        var url = baseUrl;

        if ( query != null )
        {
            var qs = new Dictionary<string, string?>();

            if ( query.Limit.HasValue == true )
                qs.Add( "limit", query.Limit.Value.ToString() );

            if ( query.Before != null )
                qs.Add( "before", query.Before );

            if ( query.After != null )
                qs.Add( "after", query.After );

            url = QueryHelpers.AddQueryString( baseUrl, qs );
        }

        var req = new HttpRequestMessage( HttpMethod.Get, url );

        return Execute<PaginatedResult<Topic>, PaginatedResult<Topic>>( req, ( x ) => x, cancellationToken );
    }

    /// <inheritdoc />
    public Task<ResendResponse<EmailReceipt>> EmailRetrieveAsync( Guid emailId, CancellationToken cancellationToken = default )
    {
        var path = $"/emails/{emailId}";
        var req = new HttpRequestMessage( HttpMethod.Get, path );

        return Execute<EmailReceipt, EmailReceipt>( req, ( x ) => x, cancellationToken );
    }
}
