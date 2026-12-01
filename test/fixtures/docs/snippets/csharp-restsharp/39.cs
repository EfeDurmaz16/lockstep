var client = new RestClient("https://api.example.com/v2/orders/ord_9/items");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""sku"":""X"",""quantity"":1,""options"":{""gift"":true}}", ParameterType.RequestBody);
var response = client.Execute(request);
