var client = new RestClient("https://api.example.com/v1/contacts");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""first-name"":""Ada"",""has space"":true,""class"":""x"",""default"":1}", ParameterType.RequestBody);
var response = client.Execute(request);
