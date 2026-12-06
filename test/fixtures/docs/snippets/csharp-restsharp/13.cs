var client = new RestClient("https://api.example.com/v1/batch");
var request = new RestRequest("", Method.Delete);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""ids"":[""a"",""b"",""c""]}", ParameterType.RequestBody);
var response = client.Execute(request);
