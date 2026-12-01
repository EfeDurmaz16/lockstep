// Excerpt of getbrevo/brevo-csharp at 75d54c2f829c1f225db37b9c430ce2e971d5b6ca, MIT license.
// src/brevo_csharp/Client/ApiClient.cs lines 21, 24-30, 110-119, 150-151, 166-175, 185-190; closing braces added.
using RestSharp.Portable;
namespace brevo_csharp.Client
{
    /// <summary>
    /// API client is mainly responsible for making the HTTP call to the API backend.
    /// </summary>
    public partial class ApiClient
    {
        public RestClient RestClient { get; set; }

        // Creates and sets up a RestRequest prior to a call.
        private RestRequest PrepareRequest(
            String path, Method method, List<KeyValuePair<String, String>> queryParams, Object postBody,
            Dictionary<String, String> headerParams, Dictionary<String, String> formParams,
            Dictionary<String, FileParameter> fileParams, Dictionary<String, String> pathParams,
            String contentType)
        {
            var request = new RestRequest(path, method);
            return request;
        }
        public Object CallApi(
            String path, Method method, List<KeyValuePair<String, String>> queryParams, Object postBody,
            Dictionary<String, String> headerParams, Dictionary<String, String> formParams,
            Dictionary<String, FileParameter> fileParams, Dictionary<String, String> pathParams,
            String contentType)
        {
            var request = PrepareRequest(
                path, method, queryParams, postBody, headerParams, formParams, fileParams,
                pathParams, contentType);

            InterceptRequest(request);
            var response = RestClient.Execute(request).Result;
            InterceptResponse(request, response);

            return (Object) response;
        }
    }
}
