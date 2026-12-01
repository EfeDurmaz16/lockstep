// Written for this test (no upstream source): a hand-written client in the WebRequest style some public C#
// SDKs use (jotform-api-csharp is one; its GPL-2.0 code is not copied). A base URL and version field, one
// private executeHttpRequest that sets req.Method and calls GetResponse, and verb wrappers that pass a literal.
using System.Net;
namespace Widgets
{
    public class ApiClient
    {
        private string baseUrl = "https://api.widgets.test/";
        private string regionBaseUrl = "https://eu.api.widgets.test/";
        private string version = "v1";
        private bool regional;

        private object executeHttpRequest(string path, NameValueCollection query, string method)
        {
            if (method == "GET" && query != null)
            {
                path = path + "?" + Encode(query);
            }
            string root = this.regional ? this.regionBaseUrl : this.baseUrl;
            WebRequest request = WebRequest.Create(root + this.version + path);
            request.Method = method;
            HttpWebResponse response = (HttpWebResponse)request.GetResponse();
            return response;
        }

        private object executeGet(string path, NameValueCollection query = null)
        {
            return executeHttpRequest(path, query, "GET");
        }

        private object executeDelete(string path, NameValueCollection query = null)
        {
            return executeHttpRequest(path, query, "DELETE");
        }

        public object getAccount()
        {
            return executeGet("/account");
        }

        public object getWidget(long widgetID)
        {
            return executeGet("/widget/" + widgetID.ToString());
        }

        public object deleteWidgetHook(long widgetID, long hookID)
        {
            return executeDelete("/widget/" + widgetID.ToString() + "/hooks/" + hookID.ToString());
        }
    }
}
