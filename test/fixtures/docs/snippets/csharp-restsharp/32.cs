var client = new RestClient("https://api.example.com/v1/webhooks");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""url"":""https://hooks.example.com/x?a=1&b=2"",""html"":""</script><b>hi</b>""}", ParameterType.RequestBody);
var response = client.Execute(request);
