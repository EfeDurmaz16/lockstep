var client = new RestClient("https://api.example.com/v1/customers");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""name"":""Ada Lovelace"",""email"":""ada@example.com""}", ParameterType.RequestBody);
var response = client.Execute(request);
