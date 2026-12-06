var client = new RestClient("https://api.example.com/v1/customers/cus_123");
var request = new RestRequest("", Method.Get);
request.AddHeader("X-Request-Id", "req-42");
var response = client.Execute(request);
