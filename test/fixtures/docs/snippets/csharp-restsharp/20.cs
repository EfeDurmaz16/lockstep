var client = new RestClient("https://api.example.com/v1/pings");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{}", ParameterType.RequestBody);
var response = client.Execute(request);
