// Excerpt of jotform/jotform-api-csharp at b5cdd8cba641bcc5792f558877211ed747a68d60, GPL-2.0 license.
// JotForm/APIClient.cs lines 13, 18-21, 35-37, 69-77, 100, 154-167, 243-246, 360-363 and 476-479; return and closing braces added.
using System.Net;
namespace JotForm
{
    public class APIClient
    {
        private string baseURL = "https://api.jotform.com/";
        private string euBaseUrl = "https://eu-api.jotform.com/";
        private string apiVersion = "v1";

        private JObject executeHttpRequest(string path, NameValueCollection parameters, string method)
        {
            if (method == "GET" && parameters != null)
            {
                path = path + "?" + ToQueryString(parameters);
            }
            string apiUrl = this.euProtected ? this.euBaseUrl : this.baseURL;
            WebRequest req = WebRequest.Create(apiUrl + this.apiVersion + path);
            req.Method = method;
            HttpWebResponse resp = (HttpWebResponse)req.GetResponse();
            return null;
        }

        private JObject executeGetRequest(string path, NameValueCollection parameters = null)
        {
            return executeHttpRequest(path, parameters, "GET");
        }

        private JObject executePostRequest(string path, NameValueCollection parameters = null)
        {
            return executeHttpRequest(path, parameters, "POST");
        }

        private JObject executeDeleteRequest(string path, NameValueCollection parameters = null)
        {
            return executeHttpRequest(path, parameters, "DELETE");
        }

        public JObject getUser()
        {
            return executeGetRequest("/user");
        }
        public JObject getForm(long formID)
        {
            return executeGetRequest("/form/" + formID.ToString());
        }
        public JObject deleteFormWebhook(long formID, long webhookID)
        {
            return executeDeleteRequest("/form/" + formID.ToString() + "/webhooks/" + webhookID.ToString());
        }
    }
}
