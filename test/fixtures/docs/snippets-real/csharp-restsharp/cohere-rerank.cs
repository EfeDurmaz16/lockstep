// Recorded 2026-12-01 from https://docs.cohere.com/v2/reference/rerank (Fern page, C# RestSharp tab, public). Documents list trimmed to two.
using RestSharp;

var client = new RestClient("https://api.cohere.com/v2/rerank");
var request = new RestRequest(Method.POST);
request.AddHeader("Authorization", "Bearer <token>");
request.AddHeader("Content-Type", "application/json");
request.AddParameter("application/json", "{\n  \"model\": \"rerank-v5.0-pro\",\n  \"query\": \"What is the capital of the United States?\",\n  \"documents\": [\n    \"Carson City is the capital city of the American state of Nevada.\",\n    \"Washington, D.C. is the capital of the United States.\"\n  ]\n}", ParameterType.RequestBody);
IRestResponse response = client.Execute(request);
