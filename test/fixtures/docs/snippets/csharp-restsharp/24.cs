var client = new RestClient("https://api.example.com/v1/settings");
var request = new RestRequest("", Method.Put);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/x-www-form-urlencoded");
request.AddParameter("application/x-www-form-urlencoded", @"theme=dark&notify=true", ParameterType.RequestBody);
var response = client.Execute(request);
