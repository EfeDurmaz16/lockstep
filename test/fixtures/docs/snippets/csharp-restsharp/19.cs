var client = new RestClient("https://api.example.com/v1/events");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"[{""type"":""a""},{""type"":""b"",""n"":2}]", ParameterType.RequestBody);
var response = client.Execute(request);
