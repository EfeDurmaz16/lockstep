var client = new RestClient("https://api.example.com/v1/locale");
var request = new RestRequest("", Method.Post);
request.AddHeader("Content-Type", "application/x-www-form-urlencoded");
request.AddParameter("application/x-www-form-urlencoded", @"city=Z%C3%BCrich&greeting=gr%C3%BC%C3%9F+dich", ParameterType.RequestBody);
var response = client.Execute(request);
