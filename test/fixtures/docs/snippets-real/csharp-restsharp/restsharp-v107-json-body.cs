// Not recorded: the RestSharp 107+ idiom (RestClientOptions, AddJsonBody with a regular string), written from the
// RestSharp usage docs to cover the second body form. Values are made up.
var options = new RestClientOptions("https://api.mail.test/v1/emails");
var client = new RestClient(options);
var request = new RestRequest("", Method.Post);
request.AddHeader("content-type", "application/json");
request.AddJsonBody("{\"to\":\"a@b.c\",\"tags\":[\"x\"]}", false);
var response = await client.PostAsync(request);
