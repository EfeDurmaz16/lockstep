var client = new RestClient("https://api.example.com/v1/customers/cus_9");
var request = new RestRequest("", Method.Put);
request.AddHeader("Idempotency-Key", "idem-123");
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""name"":""Grace""}", ParameterType.RequestBody);
var response = client.Execute(request);
