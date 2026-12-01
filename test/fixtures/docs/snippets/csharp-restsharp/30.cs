var client = new RestClient("https://api.example.com/v1/sessions?all=true");
var request = new RestRequest("", Method.Delete);
request.AddHeader("Authorization", "Bearer sk_test_123");
var response = client.Execute(request);
