var client = new RestClient("https://api.example.com/v1/files/a%20b.txt");
var request = new RestRequest("", Method.Get);
request.AddHeader("Authorization", "Bearer sk_test_123");
var response = client.Execute(request);
