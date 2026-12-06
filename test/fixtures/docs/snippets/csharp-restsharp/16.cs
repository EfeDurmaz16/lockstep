var client = new RestClient("https://api.example.com/v1/forms");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/x-www-form-urlencoded");
request.AddParameter("application/x-www-form-urlencoded", @"expr=a%26b%3Dc%2Bd&name=x", ParameterType.RequestBody);
var response = client.Execute(request);
