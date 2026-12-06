var client = new RestClient("https://api.example.com/v1/documents/doc_1");
var request = new RestRequest("", Method.Patch);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("If-Match", "\"etag-1\"");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""title"":""New""}", ParameterType.RequestBody);
var response = client.Execute(request);
