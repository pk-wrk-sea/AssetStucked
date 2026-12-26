using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;

namespace NodeLedger.Updates;

internal sealed class UpdateService(string workspace) : IDisposable
{
    private static readonly Version FirstExtendedInventoryBuild = new(0, 4, 0);
    private readonly HttpClient _http = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = Timeout.InfiniteTimeSpan };
    private readonly string _updates = PackageChecks.UpdatesRoot(workspace);
    private readonly Version _running = PackageChecks.ApplicationVersion(Environment.ProcessPath!);
    private string? _source;
    private Dictionary<string, long> _githubAssets = [];
    private ReleaseAsset[] _releases = [];
    private string? _directory;
    private ReleaseAsset? _prepared;
    private bool _signed;
    private bool _handedOff;

    private UpdateCache.Retained? _retained;
    private string? _rollbackSource;
    private ReleaseAsset? _previous;
    private string? _previousCopy;
    private string? _maintenanceNotice;

    public async Task MaintainCacheAsync(CancellationToken token)
    {
        try
        {
            // Only a successfully loaded, installed app may tidy its own profile.
            if (!PackageChecks.SamePath(workspace, PackageChecks.Workspace)
                || !PackageChecks.SamePath(Environment.ProcessPath!, PackageChecks.InstalledExe(_running))
                || InstalledVersion() != _running) return;
            _retained = UpdateCache.Read(workspace);
            for (int i = 0; i < 40 && LocalStorage.Updating(); i++)
                await Task.Delay(250, token).ConfigureAwait(false);
            if (LocalStorage.Updating()) return;
            _retained = await UpdateCache.AfterInstallAsync(workspace, _running, token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) when (UpdateCache.Unavailable(ex))
        {
            _maintenanceNotice = "Automatic cleanup could not finish. Protected files were left in place.";
        }
    }

    public void SelectRollback()
    {
        var retained = UpdateCache.Read(workspace);
        if (retained == null || retained != _retained || PackageChecks.VersionOf(retained.Asset.Version) >= _running)
            throw new InvalidDataException("Cached recovery is unavailable. Check GitHub for earlier builds.");
        Discard();
        _githubAssets.Clear();
        _rollbackSource = retained.FilePath(workspace);
        _releases = [retained.Asset];
    }

    private async Task PrepareRollbackAsync(string directory, ReleaseAsset target, CancellationToken token)
    {
        if (PackageChecks.VersionOf(target.Version) <= _running) return;
        var from = _running.ToString();
        var source = UpdateCache.Legacy(from) ?? _releases.FirstOrDefault(x => x.Version == from);
        if (source == null) return;
        if (await UpdateCache.FindAsync(workspace, source, token).ConfigureAwait(false) != null)
        {
            _previous = source;
            return;
        }
        // The installed build's MSI was pruned at the last upgrade. Acquire it
        // only during an explicit GitHub upgrade, with the same verification.
        if (!_githubAssets.TryGetValue(from, out var id)) return;
        var path = Path.Combine(directory, source.File);
        PackageChecks.NoLinks(path);
        _previousCopy = path;
        using var response = await new GitHubReleases(_http).OpenAssetAsync(id, token).ConfigureAwait(false);
        await using var input = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        await CopyInstallerAsync(input, path, source.Bytes, token).ConfigureAwait(false);
        await File.WriteAllTextAsync(path + ":Zone.Identifier", $"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={GitHubReleases.ReleasePage}/tag/v{from}\r\n", token).ConfigureAwait(false);
        await PackageChecks.VerifyAsync(path, source, true, token).ConfigureAwait(false);
        _previous = source;
    }

    public object? Storage { get; private set; }

    public void ReadStorage(CancellationToken token, HashSet<string>? selected = null)
    {
        if (_handedOff || (selected != null && _prepared != null))
            throw new InvalidOperationException("Finish the pending update first.");
        var installed = InstalledVersion();
        var limit = installed != null && installed < _running ? installed : _running;
        Storage = LocalStorage.Measure(workspace, limit, _directory, selected, token);
    }

    public object Snapshot()
    {
        string? resultFile = Path.Combine(_updates, "last-result.json");
        UpdateReceipt? receipt = null;
        if (File.Exists(resultFile) && new FileInfo(resultFile).Length < 16384)
        {
            PackageChecks.NoLinks(resultFile);
            receipt = JsonSerializer.Deserialize(File.ReadAllText(resultFile), UpdateJson.Default.UpdateReceipt);
        }
        string sourceFile = Path.Combine(_updates, "source.txt");
        if (_source is null && File.Exists(sourceFile) && new FileInfo(sourceFile).Length < 4096)
        {
            PackageChecks.NoLinks(sourceFile);
            _source = File.ReadAllText(sourceFile);
        }
        var installed = InstalledVersion();
        var baseline = installed ?? _running;
        string backupRoot = Path.Combine(_updates, "backups");
        var backups = Directory.Exists(backupRoot)
            ? new DirectoryInfo(backupRoot).EnumerateDirectories()
                .Where(folder => (folder.Attributes & FileAttributes.ReparsePoint) == 0 && File.Exists(Path.Combine(folder.FullName, "assets.json")))
                .OrderByDescending(folder => folder.CreationTimeUtc).ToArray()
            : [];
        return new
        {
            rollback = _retained == null ? null : new { version = _retained.Asset.Version, bytes = _retained.Asset.Bytes,
                removed = _retained.Removed, skipped = _retained.Skipped },
            maintenanceNotice = _maintenanceNotice,
            storage = Storage, running = _running.ToString(), installed = installed?.ToString(), source = _source,
            github = _githubAssets.Count == 0 ? null : GitHubReleases.Repository,
            catalog = _releases.Select(asset => new { asset.Version, asset.Notes, asset.Bytes, action = PackageChecks.VersionOf(asset.Version).CompareTo(baseline) switch { < 0 => "Recover", 0 => "Reinstall", _ => "Update" } }).ToArray(),
            prepared = _prepared is not null ? new { _prepared.Version, _prepared.Bytes, _prepared.Sha256, signed = _signed } : null,
            result = receipt, backups = backupRoot, backupCount = backups.Length, latestBackup = backups.FirstOrDefault()?.CreationTimeUtc,
        };
    }

    public string ReleasePage(string version)
    {
        if (!_githubAssets.ContainsKey(version))
            throw new InvalidDataException("Check GitHub before opening the selected release.");
        return $"{GitHubReleases.ReleasePage}/tag/v{PackageChecks.VersionOf(version)}";
    }

    public async Task CheckAsync(string source, CancellationToken token)
    {
        Discard();
        _releases = [];
        _rollbackSource = null;
        _githubAssets.Clear();
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(30));
        if (source.Length is < 1 or > 2048) throw new InvalidDataException("Choose a JSON release catalog or enter its HTTPS URL.");
        string catalog = source.Trim();
        byte[] json;
        if (WebSource(catalog) is { } uri)
        {
            using var response = await OpenRemoteAsync(uri, limit.Token).ConfigureAwait(false);
            await using var stream = await response.Content.ReadAsStreamAsync(limit.Token).ConfigureAwait(false);
            json = await ReadCatalogAsync(stream, limit.Token).ConfigureAwait(false);
        }
        else
        {
            if (!Path.IsPathFullyQualified(catalog) || catalog.StartsWith("\\\\", StringComparison.Ordinal)
                || !Path.GetExtension(catalog).Equals(".json", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Choose a local JSON catalog or enter an HTTPS catalog URL.");
            PackageChecks.NoLinks(catalog, allowCloud: true);
            await using var stream = File.OpenRead(catalog);
            json = await ReadCatalogAsync(stream, limit.Token).ConfigureAwait(false);
        }
        using var document = JsonDocument.Parse(json);
        JsonElement root = document.RootElement;
        if (root.GetProperty("schema").GetInt32() != 1 || root.GetProperty("product").GetString() is not ("NodeLedger" or "AssetStucked"))
            throw new InvalidDataException("The release catalog does not match this application or its supported schema.");
        JsonElement entries = root.GetProperty("releases");
        if (entries.GetArrayLength() > 40) throw new InvalidDataException("List up to 40 releases per catalog.");
        var releases = new List<ReleaseAsset>();
        foreach (JsonElement entry in entries.EnumerateArray())
        {
            var asset = new ReleaseAsset(entry.GetProperty("version").GetString() ?? "", entry.GetProperty("file").GetString() ?? "",
                entry.GetProperty("bytes").GetInt64(), entry.GetProperty("sha256").GetString() ?? "", entry.GetProperty("inventorySchema").GetInt32(),
                entry.TryGetProperty("notes", out var notes) ? notes.GetString() ?? "" : "");
            PackageChecks.Validate(asset);
            if (root.GetProperty("product").GetString() != PackageChecks.ProductFor(PackageChecks.VersionOf(asset.Version)))
                throw new InvalidDataException("The catalog product does not match the release version.");
            if (asset.Notes.Length > 1000 || releases.Any(release => release.Version == asset.Version))
                throw new InvalidDataException("Release versions must be unique and notes must be no longer than 1,000 characters.");
            releases.Add(asset);
        }
        PackageChecks.NoLinks(_updates);
        Directory.CreateDirectory(_updates);
        string settings = Path.Combine(_updates, "source.txt");
        PackageChecks.NoLinks(settings);
        await File.WriteAllTextAsync(settings, catalog, token).ConfigureAwait(false);
        _source = catalog;
        _releases = releases.OrderByDescending(asset => PackageChecks.VersionOf(asset.Version)).ToArray();
    }

    public async Task CheckGitHubAsync(CancellationToken token)
    {
        Discard();
        _releases = [];
        _rollbackSource = null;
        _githubAssets.Clear();
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(45));
        var records = await new GitHubReleases(_http).CheckAsync(limit.Token).ConfigureAwait(false);
        _githubAssets = records.ToDictionary(item => item.Release.Version, item => item.AssetId);
        _releases = records.Select(item => item.Release).ToArray();
    }

    public async Task StageAsync(string version, CancellationToken token)
    {
        if (_releases.FirstOrDefault(asset => asset.Version == version) is not { } release)
            throw new InvalidDataException("Check for updates and choose a listed build first.");
        Discard();
        var directory = PackageChecks.JobFolder(workspace, Guid.NewGuid().ToString("N"));
        PackageChecks.NoLinks(directory);
        Directory.CreateDirectory(directory);
        _directory = directory;
        long free = new DriveInfo(Path.GetPathRoot(directory)!).AvailableFreeSpace;
        if (free < release.Bytes * 4 + 128 * 1024 * 1024) throw new IOException("Free additional disk space before preparing this update.");
        var installer = Path.Combine(directory, release.File);
        var partial = Path.Combine(directory, "installer.partial");
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromMinutes(6));
        try
        {
            if (_githubAssets.TryGetValue(version, out long assetId))
            {
                using var response = await new GitHubReleases(_http).OpenAssetAsync(assetId, limit.Token).ConfigureAwait(false);
                if (response.Content.Headers.ContentLength is long expected && expected != release.Bytes)
                    throw new InvalidDataException("The GitHub download length does not match the published release.");
                await using var input = await response.Content.ReadAsStreamAsync(limit.Token).ConfigureAwait(false);
                await CopyInstallerAsync(input, partial, release.Bytes, limit.Token).ConfigureAwait(false);
                await File.WriteAllTextAsync(partial + ":Zone.Identifier", $"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={GitHubReleases.ReleasePage}/tag/v{release.Version}\r\n", limit.Token).ConfigureAwait(false);
            }
            else if (_rollbackSource is { } cached)
            {
                PackageChecks.NoLinks(cached);
                await using var input = File.OpenRead(cached);
                await CopyInstallerAsync(input, partial, release.Bytes, limit.Token).ConfigureAwait(false);
                await File.WriteAllTextAsync(partial + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", limit.Token).ConfigureAwait(false);
            }
            else if (_source is not { } source)
            {
                throw new InvalidDataException("Check the release source again before downloading the installer.");
            }
            else if (WebSource(source) is { } uri)
            {
                var package = new Uri(uri, release.File);
                using var response = await OpenRemoteAsync(package, limit.Token).ConfigureAwait(false);
                if (response.Content.Headers.ContentLength is long expected && expected != release.Bytes)
                    throw new InvalidDataException("The download length does not match the catalog.");
                await using var input = await response.Content.ReadAsStreamAsync(limit.Token).ConfigureAwait(false);
                await CopyInstallerAsync(input, partial, release.Bytes, limit.Token).ConfigureAwait(false);
                await File.WriteAllTextAsync(partial + ":Zone.Identifier", $"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl={package.AbsoluteUri}\r\n", limit.Token).ConfigureAwait(false);
            }
            else
            {
                var package = Path.Combine(Path.GetDirectoryName(source)!, release.File);
                PackageChecks.NoLinks(package, allowCloud: true);
                await using var input = File.OpenRead(package);
                await CopyInstallerAsync(input, partial, release.Bytes, limit.Token).ConfigureAwait(false);
                // Preserve the source zone stream if Explorer marked the local installer as downloaded.
                try
                {
                    await using var zone = File.OpenRead(package + ":Zone.Identifier");
                    if (zone.Length <= 8192)
                    {
                        await using var output = File.Create(partial + ":Zone.Identifier");
                        await zone.CopyToAsync(output, limit.Token).ConfigureAwait(false);
                    }
                }
                catch (FileNotFoundException) { }
            }
            File.Move(partial, installer);
            var verify = await PackageChecks.VerifyAsync(installer, release, true, limit.Token).ConfigureAwait(false);
            try
            {
                await PrepareRollbackAsync(directory, release, limit.Token).ConfigureAwait(false);
            }
            catch (Exception ex) when (UpdateCache.Unavailable(ex) || ex is HttpRequestException)
            {
                // Missing recovery media must not break a valid update or trigger destructive pruning.
                if (_previousCopy != null) DeleteIfPresent(_previousCopy);
                _previousCopy = null;
                _maintenanceNotice = "Recovery copy unavailable. Automatic cleanup will leave the previous cache intact.";
            }
            _signed = verify.Signed;
            _prepared = release;
        }
        catch
        {
            DeleteIfPresent(partial);
            DeleteIfPresent(installer);
            Discard();
            throw;
        }
    }

    public void CanApply(string version, bool unsigned)
    {
        if (!PackageChecks.SamePath(workspace, PackageChecks.Workspace))
            throw new InvalidOperationException("Use the regular application profile to start Windows Installer.");
        if (_prepared?.Version != version || _directory is null || _handedOff)
            throw new InvalidDataException("Prepare the selected release first.");
        if (!_signed && !unsigned) throw new InvalidDataException("Acknowledge this unsigned package before installing.");
    }

    public async Task HandOffAsync(string version, bool unsigned, CancellationToken token)
    {
        CanApply(version, unsigned);
        var directory = _directory!;
        var release = _prepared!;
        await EnsureInventoryCompatibilityAsync(release, token).ConfigureAwait(false);
        await PackageChecks.VerifyAsync(Path.Combine(directory, release.File), release, unsigned, token).ConfigureAwait(false);
        var backup = await BackupAsync(token).ConfigureAwait(false);
        string helper = Path.Combine(directory, "AssetStucked.UpdateHelper.exe");
        string original = Path.Combine(AppContext.BaseDirectory, "AssetStucked.UpdateHelper.exe");
        PackageChecks.NoLinks(helper);
        PackageChecks.NoLinks(original, allowCloud: true);
        File.Copy(original, helper, overwrite: true);
        using var current = Process.GetCurrentProcess();
        var job = new UpdateJob(Path.GetFileName(directory), workspace, current.Id, current.StartTime.ToUniversalTime().Ticks,
            Environment.ProcessPath!, _running.ToString(), release, unsigned, backup, _previous);
        var child = new ProcessStartInfo(helper) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, WorkingDirectory = directory };
        using var process = Process.Start(child) ?? throw new IOException("Windows did not start the update helper.");
        try
        {
            await process.StandardInput.WriteLineAsync(JsonSerializer.Serialize(job, UpdateJson.Default.UpdateJob)).ConfigureAwait(false);
            process.StandardInput.Close();
            var ready = await process.StandardOutput.ReadLineAsync(token).AsTask().WaitAsync(TimeSpan.FromSeconds(25), token).ConfigureAwait(false);
            if (ready != "ready" || process.HasExited) throw new IOException(ready?.StartsWith("error ", StringComparison.Ordinal) is true ? ready[6..] : "The update helper did not acknowledge the handoff.");
            _handedOff = true;
        }
        catch
        {
            if (!process.HasExited) process.Kill(); // Parent is still running. Setup cannot have started.
            await process.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            throw;
        }
    }

    private async Task EnsureInventoryCompatibilityAsync(ReleaseAsset release, CancellationToken token)
    {
        if (PackageChecks.VersionOf(release.Version) >= FirstExtendedInventoryBuild) return;
        string path = Path.Combine(workspace, "assets.json");
        if (!File.Exists(path)) return;
        PackageChecks.NoLinks(path);
        await using var input = File.OpenRead(path);
        if (input.Length > 192L * 1024 * 1024) throw new IOException("The inventory exceeds the update backup limit.");
        using var document = await JsonDocument.ParseAsync(input, cancellationToken: token).ConfigureAwait(false);
        if (document.RootElement.TryGetProperty("fields", out _) || document.RootElement.TryGetProperty("deleted", out _))
            throw new InvalidDataException("This build predates the current inventory format. The installation was stopped to protect your data.");
    }

    private async Task<string?> BackupAsync(CancellationToken token)
    {
        string inventory = Path.Combine(workspace, "assets.json");
        if (!File.Exists(inventory)) return null;
        PackageChecks.NoLinks(inventory);
        string folder = Path.Combine(_updates, "backups", $"{DateTime.UtcNow:yyyyMMdd-HHmmss}-{_running}-{Guid.NewGuid().ToString("N")[..8]}");
        PackageChecks.NoLinks(folder);
        Directory.CreateDirectory(folder);
        var path = Path.Combine(folder, "assets.json");
        await using var input = File.OpenRead(inventory);
        if (input.Length > 192L * 1024 * 1024) throw new IOException("The inventory exceeds the update backup limit.");
        using (var document = await JsonDocument.ParseAsync(input, cancellationToken: token).ConfigureAwait(false))
        {
            var data = document.RootElement;
            if (!data.TryGetProperty("assets", out var rows) || rows.ValueKind != JsonValueKind.Array || !data.TryGetProperty("columns", out var columns) || columns.ValueKind != JsonValueKind.Array)
                throw new InvalidDataException("The inventory schema is not supported. Export your inventory and inspect the saved file before updating.");
        }
        input.Position = 0;
        string sha = Convert.ToHexString(await SHA256.HashDataAsync(input, token).ConfigureAwait(false)).ToLowerInvariant();
        input.Position = 0;
        await CopyInstallerAsync(input, path, input.Length, token).ConfigureAwait(false);
        await File.WriteAllTextAsync(Path.Combine(folder, "SHA256.txt"), sha + "  assets.json\n", token).ConfigureAwait(false);
        return path;
    }

    private static Version? InstalledVersion()
    {
        foreach (var path in PackageChecks.InstallPaths)
        {
            if (!File.Exists(path)) continue;
            PackageChecks.NoLinks(path);
            return PackageChecks.ApplicationVersion(path);
        }
        return null;
    }

    private static Uri? WebSource(string source)
    {
        if (!source.Contains("://", StringComparison.Ordinal)) return null;
        if (!Uri.TryCreate(source, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || uri.UserInfo.Length > 0
            || uri.Query.Length > 0 || uri.Fragment.Length > 0 || !uri.AbsolutePath.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("Use an HTTPS JSON catalog without credentials, query parameters, or fragments.");
        return uri;
    }

    private async Task<HttpResponseMessage> OpenRemoteAsync(Uri uri, CancellationToken token)
    {
        var response = await _http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
        if (response.IsSuccessStatusCode) return response;
        var status = (int)response.StatusCode;
        response.Dispose();
        throw new IOException($"Update server returned HTTP {status}. Use the final HTTPS catalog and installer URLs.");
    }

    private static async Task<byte[]> ReadCatalogAsync(Stream input, CancellationToken token)
    {
        const int maximum = 128 * 1024;
        var data = new byte[maximum + 1];
        int length = await input.ReadAtLeastAsync(data, data.Length, false, token).ConfigureAwait(false);
        if (length > maximum) throw new InvalidDataException("The catalog exceeds 128 KiB.");
        return data[..length];
    }

    private static async Task CopyInstallerAsync(Stream input, string output, long size, CancellationToken token)
    {
        await using var destination = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.Asynchronous);
        byte[] buffer = new byte[65536];
        long total = 0;
        int count;
        while ((count = await input.ReadAsync(buffer, token).ConfigureAwait(false)) != 0)
        {
            total += count;
            if (total > size) throw new InvalidDataException("The file exceeds the expected size.");
            await destination.WriteAsync(buffer.AsMemory(0, count), token).ConfigureAwait(false);
        }
        if (total != size) throw new InvalidDataException("The file size differs from the catalog.");
    }

    public void Discard()
    {
        if (_handedOff || _directory is null) return;
        PackageChecks.NoLinks(_directory);
        if (_prepared is not null) DeleteIfPresent(Path.Combine(_directory, _prepared.File));
        if (_previousCopy != null) DeleteIfPresent(_previousCopy);
        _previousCopy = null;
        _previous = null;
        DeleteIfPresent(Path.Combine(_directory, "installer.partial"));
        DeleteIfPresent(Path.Combine(_directory, "AssetStucked.UpdateHelper.exe"));
        if (!Directory.EnumerateFileSystemEntries(_directory).Any()) Directory.Delete(_directory);
        _directory = null;
        _prepared = null;
    }

    private static void DeleteIfPresent(string path)
    {
        PackageChecks.NoLinks(path);
        if (File.Exists(path)) File.Delete(path);
    }

    public void Dispose()
    {
        _http.Dispose();
    }
}
