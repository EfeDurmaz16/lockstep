using System.Net.Http.Headers;
var client = new HttpClient();
var request = new HttpRequestMessage
{
    Method = HttpMethod.Get,
    RequestUri = new Uri("https://api.example.com/v1/me"),
    Headers =
    {
        { "Authorization", "Bearer sk_test_123" },
        { "Accept", "application/json" },
        { "Accept-Language", "en-US" },
        { "X-Api-Version", "2024-01-01" },
        { "Cache-Control", "no-cache" },
    },
};
using (var response = await client.SendAsync(request))
{
    response.EnsureSuccessStatusCode();
    var body = await response.Content.ReadAsStringAsync();
    Console.WriteLine(body);
}
