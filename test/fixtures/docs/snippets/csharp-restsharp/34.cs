var client = new RestClient("https://api.example.com/v1/carts");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""lines"":[{""id"":""l1"",""qty"":1,""tags"":[""red"",""xl""]},{""id"":""l2"",""qty"":3,""tags"":[]}]}", ParameterType.RequestBody);
var response = client.Execute(request);
