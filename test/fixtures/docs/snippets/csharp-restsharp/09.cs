var client = new RestClient("https://api.example.com/v1/templates");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""body"":""Hello {{name}}, it's ${amount} #{x}"",""price"":""$5""}", ParameterType.RequestBody);
var response = client.Execute(request);
