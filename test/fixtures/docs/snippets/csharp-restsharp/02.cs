var client = new RestClient("https://api.example.com/v1/customers?limit=10&starting_after=cus_1");
var request = new RestRequest("", Method.Get);
request.AddHeader("Accept", "application/json");
request.AddHeader("Authorization", "Bearer sk_test_123");
var response = client.Execute(request);
