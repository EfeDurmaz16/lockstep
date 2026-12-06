var client = new RestClient("https://api.example.com/v1/profiles");
var request = new RestRequest("", Method.Post);
request.AddHeader("Authorization", "Bearer sk_test_123");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", @"{""handle"":""ada"",""age"":36,""admin"":false,""score"":0.5,""tags"":[""math"",""poetry""],""address"":{""city"":""London"",""zip"":""W1""},""bio"":"""",""spouse"":null,""langs"":[{""code"":""en""}],""rank"":-1}", ParameterType.RequestBody);
var response = client.Execute(request);
