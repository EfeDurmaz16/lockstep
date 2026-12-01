var client = new RestClient("https://api.example.com/v1/measurements");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""value"":3.14,""delta"":-2,""zero"":0,""big"":15000000000}", ParameterType.RequestBody);
var response = client.Execute(request);
