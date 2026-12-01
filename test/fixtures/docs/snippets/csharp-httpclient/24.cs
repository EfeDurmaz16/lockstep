using System.Net.Http.Headers;
var client = new HttpClient();
var request = new HttpRequestMessage
{
    Method = HttpMethod.Put,
    RequestUri = new Uri("https://api.example.com/v1/settings"),
    Headers =
    {
        { "Authorization", "Bearer sk_test_123" },
    },
    Content = new StringContent("theme=dark&notify=true")
    {
        Headers =
        {
            ContentType = new MediaTypeHeaderValue("application/x-www-form-urlencoded")
        }
    }
};
using (var response = await client.SendAsync(request))
{
    response.EnsureSuccessStatusCode();
    var body = await response.Content.ReadAsStringAsync();
    Console.WriteLine(body);
}
