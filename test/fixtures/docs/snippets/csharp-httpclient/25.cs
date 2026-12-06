using System.Net.Http.Headers;
var client = new HttpClient();
var request = new HttpRequestMessage
{
    Method = HttpMethod.Patch,
    RequestUri = new Uri("https://api.example.com/v1/documents/doc_1"),
    Headers =
    {
        { "Authorization", "Bearer sk_test_123" },
        { "If-Match", "\"etag-1\"" },
    },
    Content = new StringContent("{\"title\":\"New\"}")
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
