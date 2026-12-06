var client = new RestClient("https://api.example.com/v1/health?verbose=1");
var request = new RestRequest("", Method.Head);
var response = client.Execute(request);
