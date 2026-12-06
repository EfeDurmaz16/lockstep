var client = new RestClient("https://api.example.com/v1/messages");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "text/plain");
request.AddParameter("text/plain", @"hello world", ParameterType.RequestBody);
var response = client.Execute(request);
