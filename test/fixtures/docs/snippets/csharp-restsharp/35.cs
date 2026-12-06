var client = new RestClient("https://api.example.com/v1/notes");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "text/plain");
request.AddParameter("text/plain", @"line one
line two", ParameterType.RequestBody);
var response = client.Execute(request);
