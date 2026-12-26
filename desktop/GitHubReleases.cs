using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;

namespace NodeLedger.Updates;

internal sealed class GitHubReleases(HttpClient http)
{
    public const string Repository = "pk-wrk-sea/AssetStucked";
    public const string ReleasePage = "https://github.com/" + Repository + "/releases";
    private const string ApiRoot = "https://api.github.com/repos/" + Repository + "/releases";
    private static readonly HashSet<string> AssetHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"
    };

    public async Task<(ReleaseAsset Release, long AssetId)[]> CheckAsync(CancellationToken token)
    {
        using var request = Request(new Uri(ApiRoot + "?per_page=30"), "application/vnd.github+json");
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        RequireGitHubResponse(response);
        await using var input = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        var buffer = new byte[512 * 1024 + 1];
        int size = await input.ReadAtLeastAsync(buffer, buffer.Length, false, token).ConfigureAwait(false);
        if (size == buffer.Length) throw new InvalidDataException("The GitHub release list exceeds its size limit.");
        using var catalog = JsonDocument.Parse(buffer.AsMemory(0, size));
        var result = new List<(ReleaseAsset Release, long AssetId)>();
        var versions = new HashSet<string>(StringComparer.Ordinal);
        foreach (var entry in catalog.RootElement.EnumerateArray())
        {
            if (entry.GetProperty("draft").GetBoolean()) continue;
            string tag = entry.GetProperty("tag_name").GetString() ?? "";
            if (!tag.StartsWith('v')) continue;
            string version = tag[1..];
            try { _ = PackageChecks.VersionOf(version); } catch (InvalidDataException) { continue; }
            string name = PackageChecks.InstallerFor(PackageChecks.VersionOf(version));
            foreach (var asset in entry.GetProperty("assets").EnumerateArray())
            {
                if (asset.GetProperty("name").GetString() != name || asset.GetProperty("state").GetString() != "uploaded") continue;
                if (asset.GetProperty("browser_download_url").GetString() != $"{ReleasePage}/download/{tag}/{name}") continue;
                string digest = asset.TryGetProperty("digest", out var rawDigest) ? rawDigest.GetString() ?? "" : "";
                if (!digest.StartsWith("sha256:", StringComparison.Ordinal) || !asset.GetProperty("id").TryGetInt64(out long id) || id <= 0) continue;
                string notes = entry.TryGetProperty("body", out var body) ? body.GetString() ?? "" : "";
                var release = new ReleaseAsset(version, name, asset.GetProperty("size").GetInt64(), digest[7..], 1, notes[..Math.Min(notes.Length, 1000)]);
                try { PackageChecks.Validate(release); } catch (InvalidDataException) { continue; }
                if (versions.Add(release.Version)) result.Add((release, id));
            }
        }
        if (result.Count == 0) throw new InvalidDataException("The project has no Windows installer on GitHub with a published SHA-256 digest.");
        return result.OrderByDescending(item => PackageChecks.VersionOf(item.Release.Version)).ToArray();
    }

    public async Task<HttpResponseMessage> OpenAssetAsync(long assetId, CancellationToken token)
    {
        using var request = Request(new Uri($"{ApiRoot}/assets/{assetId}"), "application/octet-stream");
        var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        for (int redirect = 0; redirect < 3 && IsRedirect(response.StatusCode); redirect++)
        {
            Uri? next = response.Headers.Location;
            response.Dispose();
            if (next is not { IsAbsoluteUri: true, Scheme: "https", Port: 443 } || next.UserInfo.Length > 0 || !AssetHosts.Contains(next.IdnHost))
                throw new IOException("GitHub returned an unexpected installer download host.");
            // GitHub supplies a short-lived signed CDN link.
            using var download = new HttpRequestMessage(HttpMethod.Get, next);
            download.Headers.UserAgent.ParseAdd("AssetStucked-Updater/1.0");
            response = await http.SendAsync(download, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        }
        RequireGitHubResponse(response);
        return response;
    }

    private static HttpRequestMessage Request(Uri uri, string accept)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.UserAgent.ParseAdd("AssetStucked-Updater/1.0");
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue(accept));
        request.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
        return request;
    }

    private static bool IsRedirect(HttpStatusCode status) => (int)status is 301 or 302 or 303 or 307 or 308;

    private static void RequireGitHubResponse(HttpResponseMessage response)
    {
        int status = (int)response.StatusCode;
        if (status == 200) return;
        var limited = status == 429 || status == 403 && response.Headers.TryGetValues("X-RateLimit-Remaining", out var values) && values.Contains("0");
        response.Dispose();
        throw new IOException(limited
            ? "GitHub request limit reached. Try again later or choose a local release catalog."
            : $"GitHub returned HTTP {status} for {Repository}. Check the connection and try again.");
    }
}
