using System.Net;
using System.Text;

namespace FutoBackups.Windows.Tests;

public sealed record RecordedRequest(Uri Url);

public sealed class FakeHttp : HttpMessageHandler
{
    private readonly Queue<Func<HttpResponseMessage>> responses = new();

    public List<RecordedRequest> Requests { get; } = [];

    public HttpClient Client() => new(this, disposeHandler: false);

    public FakeHttp Respond(int status, string body)
    {
        responses.Enqueue(() => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        return this;
    }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        Requests.Add(new RecordedRequest(request.RequestUri!));
        return Task.FromResult(responses.Dequeue()());
    }
}
