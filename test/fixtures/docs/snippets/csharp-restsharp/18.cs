var client = new RestClient("https://api.example.com/v1/me");
var request = new RestRequest("", Method.Get);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Accept", "application/json");
request.AddHeader("Accept-Language", "en-US");
request.AddHeader("X-Api-Version", "2024-01-01");
request.AddHeader("Cache-Control", "no-cache");
var response = client.Execute(request);
