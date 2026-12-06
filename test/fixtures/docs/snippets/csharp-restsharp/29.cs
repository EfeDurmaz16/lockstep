var client = new RestClient("https://api.example.com/v1/flags");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""enabled"":true,""archived"":false,""deleted_at"":null}", ParameterType.RequestBody);
var response = client.Execute(request);
