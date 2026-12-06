var client = new RestClient("https://api.example.com/v1/orders");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""customer"":""cus_123"",""items"":[{""sku"":""A-1"",""quantity"":2},{""sku"":""B-2"",""quantity"":1}],""paid"":false,""note"":null,""total"":1999}", ParameterType.RequestBody);
var response = client.Execute(request);
