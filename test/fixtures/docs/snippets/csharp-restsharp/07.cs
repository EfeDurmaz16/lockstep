var client = new RestClient("https://api.example.com/v1/notes");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""text"":""She said \""hi\""\nthen left\ttab"",""path"":""C:\\Users\\ada""}", ParameterType.RequestBody);
var response = client.Execute(request);
