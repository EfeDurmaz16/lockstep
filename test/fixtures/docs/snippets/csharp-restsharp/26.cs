var client = new RestClient("https://api.example.com/v1/deep");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""a"":{""b"":{""c"":{""d"":""deep""}}},""list"":[[1,2],[3]]}", ParameterType.RequestBody);
var response = client.Execute(request);
