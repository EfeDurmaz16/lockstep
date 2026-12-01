// Excerpt of resend/resend-dotnet at aa1721f49cd2558f8b471843075ab9e2c9680fdd, MIT license.
// src/Resend/ResendClient.cs lines 9-17, 34-35, 66-68 and 698-715; the return statement and closing braces are added.
namespace Resend;

/// <summary>
/// Resend client implementation.
/// </summary>
public partial class ResendClient : IResend
{
    private readonly bool _throw;
    private readonly HttpClient _http;
    public ResendClient( IOptionsSnapshot<ResendClientOptions> options, HttpClient httpClient )
    {
        _http = httpClient;
        _throw = options.Value.ThrowExceptions;
    }

    /// <summary />
    private async Task<ResendResponse<T2>> Execute<T1, T2>( HttpRequestMessage req,
        Func<T1, T2> map,
        CancellationToken cancellationToken )
    {
        /*
         * 
         */
        HttpResponseMessage resp;

        try
        {
            resp = await _http.SendAsync( req, HttpCompletionOption.ResponseContentRead, cancellationToken ).ConfigureAwait( false );
        }
        catch ( TaskCanceledException )
        {
            throw;
        }
        return default!;
    }
}
