var client = new RestClient("https://api.example.com/v1/invoices?status=open&limit=5");
var request = new RestRequest("", Method.Get);
request.AddHeader("Accept", "application/json");
request.AddHeader("User-Agent", "docs-example/1.0");
var response = client.Execute(request);
