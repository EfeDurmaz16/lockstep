// Excerpt of getbrevo/brevo-csharp at 75d54c2f829c1f225db37b9c430ce2e971d5b6ca, MIT license.
// src/brevo_csharp/Api/AccountApi.cs lines 15-20, 131-132, 185, 241-244, 278-281 and 283; return and closing braces added.
using RestSharp.Portable;
using brevo_csharp.Client;
using brevo_csharp.Model;

namespace brevo_csharp.Api
{
    public partial class AccountApi : IAccountApi
    {
        public brevo_csharp.Client.Configuration Configuration {get; set;}
        public ApiResponse< GetAccount > GetAccountWithHttpInfo ()
        {

            var localVarPath = "./account";
            // make the HTTP request
            IRestResponse localVarResponse = (IRestResponse) this.Configuration.ApiClient.CallApi(localVarPath,
                Method.GET, localVarQueryParams, localVarPostBody, localVarHeaderParams, localVarFormParams, localVarFileParams,
                localVarPathParams, localVarHttpContentType);
            int localVarStatusCode = (int) localVarResponse.StatusCode;
            return null;
        }
    }
}
