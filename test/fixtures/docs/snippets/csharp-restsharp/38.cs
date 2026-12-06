var client = new RestClient("https://api.example.com/v1/me");
var request = new RestRequest("", Method.Get);
request.AddHeader("Authorization", "Basic dXNlcjpwYXNz");
var response = client.Execute(request);
