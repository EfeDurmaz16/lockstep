var client = new RestClient("https://api.acme.dev:8443/v2/status");
var request = new RestRequest("", Method.Get);
request.AddHeader("Accept", "application/json");
var response = client.Execute(request);
