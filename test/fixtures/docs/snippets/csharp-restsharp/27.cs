var client = new RestClient("https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de");
var request = new RestRequest("", Method.Get);
request.AddHeader("Accept", "application/json");
var response = client.Execute(request);
