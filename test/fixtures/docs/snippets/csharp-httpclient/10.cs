using System.Net.Http.Headers;
var client = new HttpClient();
var request = new HttpRequestMessage
{
    Method = HttpMethod.Put,
    RequestUri = new Uri("https://api.example.com/v1/customers/cus_123"),
    Headers =
    {
        { "Authorization", "Bearer sk_test_123" },
    },
    Content = new StringContent("{\"name\":\"Ada\",\"metadata\":{\"tier\":\"gold\",\"score\":9.5}}")
    {
        Headers =
        {
            ContentType = new MediaTypeHeaderValue("application/json")
        }
    }
};
using (var response = await client.SendAsync(request))
{
    response.EnsureSuccessStatusCode();
    var body = await response.Content.ReadAsStringAsync();
    Console.WriteLine(body);
}
