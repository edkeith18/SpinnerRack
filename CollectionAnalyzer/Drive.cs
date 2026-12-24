using Microsoft.Identity.Client;
using System.Net;
using System.Text.Json;
using SpinnerRack.Services;

namespace SpinnerRack.CollectionAnalyzer;

sealed class Drive(string clientId) : IDisposable
{
    const string Graph = "https://graph.microsoft.com/v1.0/me/drive/";
    static readonly string[] Scopes = ["https://graph.microsoft.com/Files.Read"];
    readonly IPublicClientApplication app = PublicClientApplicationBuilder.Create(clientId)
        .WithAuthority(AzureCloudInstance.AzurePublic, AadAuthorityAudience.PersonalMicrosoftAccount)
        .WithRedirectUri("http://localhost").Build();
    readonly HttpClient http = new() { Timeout = Timeout.InfiniteTimeSpan };
    IAccount? account;
    public void Dispose() => http.Dispose();

    public async Task SignIn(CancellationToken ct)
    {
        account = (await app.AcquireTokenInteractive(Scopes).ExecuteAsync(ct)).Account;
    }

    // Only first-party Graph requests get a bearer header. HttpClient clears
    // Authorization when following the temporary /content redirect.
    async Task<T> Get<T>(string url, Func<HttpResponseMessage,CancellationToken,Task<T>> read, CancellationToken ct)
    {
        var uri = new Uri(url);
        if (uri.GetLeftPart(UriPartial.Authority) != "https://graph.microsoft.com")
            throw new InvalidDataException("Unexpected pagination origin.");
        bool refresh = false;
        for (int attempt = 0; ; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            var token = await app.AcquireTokenSilent(Scopes, account).WithForceRefresh(refresh).ExecuteAsync(ct);
            refresh = false;
            using var request = new HttpRequestMessage(HttpMethod.Get, uri);
            request.Headers.Authorization = new("Bearer", token.AccessToken);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromMinutes(5));
            var delay = TimeSpan.FromSeconds((1 << attempt) + Random.Shared.NextDouble());
            try
            {
                using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                if (response.IsSuccessStatusCode) return await read(response, timeout.Token);
                if (response.StatusCode == HttpStatusCode.Unauthorized)
                {
                    if (attempt >= 1) throw new UnauthorizedAccessException();
                    refresh = true;
                    continue;
                }
                if (attempt == 4 || (int)response.StatusCode < 500 && (int)response.StatusCode is not (408 or 429))
                    throw new HttpRequestException("Graph request failed.", null, response.StatusCode);
                var after = response.Headers.RetryAfter;
                var wait = after?.Delta ?? after?.Date - DateTimeOffset.UtcNow;
                if (wait > delay) delay = wait.Value;
            }
            catch (HttpRequestException e) when (e.StatusCode == null && attempt < 4) { }
            catch (IOException) when (attempt < 4) { }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested && attempt < 4) { }
            await Task.Delay(delay, ct);
        }
    }

    Task<JsonDocument> Json(string url, CancellationToken ct) => Get(url, async (r, token) =>
        await JsonDocument.ParseAsync(await r.Content.ReadAsStreamAsync(token), cancellationToken:token), ct);

    public async Task<(string Scope, List<Item> Items)> Discover(string root, int limit, Action<int,int> progress, CancellationToken ct)
    {
        var path = string.Join('/', root.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.EscapeDataString));
        using var folder = await Json(Graph + "root" + (path == "" ? "" : ":/" + path), ct);
        var id = folder.RootElement.GetProperty("id").GetString()!;
        var items = await DiscoverItems(id, limit, Json, progress, ct);
        return (account!.HomeAccountId.Identifier + "/" + id, items);
    }

    internal static async Task<List<Item>> DiscoverItems(string id, int limit,
        Func<string,CancellationToken,Task<JsonDocument>> fetch, Action<int,int> progress, CancellationToken ct)
    {
        var pending = new Queue<(string Id,string Prefix)>();
        pending.Enqueue((id, ""));
        var visited = new HashSet<string>();
        var found = new Dictionary<string,Item>();
        while (found.Count < limit && pending.TryDequeue(out var dir))
        {
            if (!visited.Add(dir.Id)) continue;
            string? next = Graph + "items/" + Uri.EscapeDataString(dir.Id)
                + "/children?$select=id,name,size,eTag,lastModifiedDateTime,folder,file&$top=200";
            if (limit != int.MaxValue) next += "&$orderby=name";
            while (found.Count < limit && next != null)
            {
                using var data = await fetch(next, ct);
                foreach (var entry in data.RootElement.GetProperty("value").EnumerateArray())
                {
                    var itemId = entry.GetProperty("id").GetString()!;
                    var name = entry.GetProperty("name").GetString()!;
                    var relative = dir.Prefix + name;
                    if (entry.TryGetProperty("folder", out _)) pending.Enqueue((itemId, relative + "/"));
                    else if (Path.GetExtension(name).ToLowerInvariant() is ".cbz" or ".cbr")
                    {
                        found[itemId] = new(itemId, relative, entry.GetProperty("size").GetInt64(),
                            entry.TryGetProperty("lastModifiedDateTime", out var modified) ? modified.GetDateTimeOffset() : null,
                            entry.TryGetProperty("eTag", out var version) ? version.GetString() : null);
                        if (found.Count == limit) break;
                    }
                }
                progress(visited.Count, found.Count);
                next = data.RootElement.TryGetProperty("@odata.nextLink", out var link) ? link.GetString() : null;
            }
        }
        return found.Values.OrderBy(i => ArchiveRules.NaturalKey(i.Path), StringComparer.OrdinalIgnoreCase).ToList();
    }

    public Task<byte[]> Download(Item item, CancellationToken ct) =>
        Get(Graph + "items/" + Uri.EscapeDataString(item.Id) + "/content", async (r, token) => {
            if (r.Content.Headers.ContentLength is long length && length != item.Size) throw new IOException();
            var bytes = new byte[checked((int)item.Size)];
            var stream = await r.Content.ReadAsStreamAsync(token);
            await stream.ReadExactlyAsync(bytes, token);
            if (await stream.ReadAsync(new byte[1], token) != 0) throw new IOException();
            return bytes;
        }, ct);
}
