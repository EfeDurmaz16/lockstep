var client = new RestClient("https://api.example.com/v1/customers/cus_123");
var request = new RestRequest("", Method.Put);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""name"":""Ada"",""metadata"":{""tier"":""gold"",""score"":9.5}}", ParameterType.RequestBody);
var response = client.Execute(request);
