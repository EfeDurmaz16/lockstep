var client = new RestClient("https://api.example.com/v1/customers/cus_123");
var request = new RestRequest("", Method.Patch);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""email"":""new@example.com""}", ParameterType.RequestBody);
var response = client.Execute(request);
