var client = new RestClient("https://api.example.com/v1/tokens");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/x-www-form-urlencoded");
request.AddParameter("application/x-www-form-urlencoded", @"grant_type=client_credentials&scope=read+write", ParameterType.RequestBody);
var response = client.Execute(request);
