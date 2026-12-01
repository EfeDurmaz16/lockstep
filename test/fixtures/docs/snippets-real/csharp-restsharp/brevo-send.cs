// Recorded 2026-12-01 from https://developers.brevo.com/reference/send-transac-email (Fern page, C# RestSharp tab, public). Unchanged.
using RestSharp;

var client = new RestClient("https://api.brevo.com/v3/smtp/email");
var request = new RestRequest(Method.POST);
request.AddHeader("api-key", "<api-key>");
IRestResponse response = client.Execute(request);
