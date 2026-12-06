using System.Net.Http.Headers;
var client = new HttpClient();
var request = new HttpRequestMessage
{
    Method = HttpMethod.Post,
    RequestUri = new Uri("https://api.example.com/v1/tokens"),
    Content = new StringContent("grant_type=client_credentials&scope=read+write")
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
