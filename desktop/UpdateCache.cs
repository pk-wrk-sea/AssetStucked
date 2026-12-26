using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace NodeLedger.Updates;

internal static class UpdateCache
{
    // Older helpers did not include the starting version or package digest in the receipt.
    // These are the two published public installers that can start the transition.
    internal static ReleaseAsset? Legacy(string version) => version switch
    {
        "0.9.9" => new(version, "AssetStucked-0.9.9-win-x64.msi", 71886521,
            "f534db81a4fb1ea892bacb6494bbb0627913b5a5b3c693daeeaf79ca4b77cd01", 1, ""),
        "0.9.8" => new(version, "AssetStucked-0.9.8-win-x64.msi", 71870096,
            "1953ad25f73e40cd1cea409d6f92f0223d0d69a7c6827e991bc5f59e25fb3ca9", 1, ""),
        _ => null
    };

    internal sealed record Retained(string ReceiptJob, string Job, ReleaseAsset Asset, long Removed, int Skipped)
    {
        public string FilePath(string workspace) => Path.Combine(PackageChecks.JobFolder(workspace, Job), Asset.File);
    }

    internal static bool Unavailable(Exception ex) => ex is IOException or InvalidDataException
        or UnauthorizedAccessException or JsonException or ArgumentException or FormatException or System.ComponentModel.Win32Exception;

    private static string Marker(string workspace) => Path.Combine(PackageChecks.UpdatesRoot(workspace), "rollback.json");

    internal static Retained? Read(string workspace)
    {
        var path = Marker(workspace);
        if (!File.Exists(path)) return null;
        PackageChecks.NoLinks(path);
        if (new FileInfo(path).Length > 16384) throw new InvalidDataException("Invalid rollback record.");
        var saved = JsonSerializer.Deserialize<Retained>(File.ReadAllText(path));
        if (saved?.Asset?.Sha256 is null || !Guid.TryParseExact(saved.Job, "N", out _)
            || !Guid.TryParseExact(saved.ReceiptJob, "N", out _)) throw new InvalidDataException("Invalid rollback record.");
        PackageChecks.Validate(saved.Asset);
        PackageChecks.NoLinks(saved.FilePath(workspace));
        return File.Exists(saved.FilePath(workspace)) ? saved : null;
    }

    private static void Save(string workspace, Retained saved)
    {
        var path = Marker(workspace);
        PackageChecks.NoLinks(path);
        var temp = path + "." + Guid.NewGuid().ToString("N");
        using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            JsonSerializer.Serialize(file, saved);
        File.Move(temp, path, true);
    }

    private static IEnumerable<string> Finished(string workspace)
    {
        string root = Path.Combine(PackageChecks.UpdatesRoot(workspace), "jobs");
        PackageChecks.NoLinks(root);
        if (!Directory.Exists(root)) yield break;
        foreach (var dir in new DirectoryInfo(root).EnumerateDirectories())
        {
            if (!Guid.TryParseExact(dir.Name, "N", out _) || dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
            var log = new FileInfo(Path.Combine(dir.FullName, "installer.log"));
            if (log.Exists && !log.Attributes.HasFlag(FileAttributes.ReparsePoint) && log.Length > 0)
                yield return dir.FullName;
        }
    }

    internal static async Task<string?> FindAsync(string workspace, ReleaseAsset asset, CancellationToken token)
    {
        PackageChecks.Validate(asset);
        foreach (var dir in Finished(workspace))
        {
            token.ThrowIfCancellationRequested();
            var path = Path.Combine(dir, asset.File);
            if (!File.Exists(path)) continue;
            try
            {
                await PackageChecks.VerifyAsync(path, asset, true, token).ConfigureAwait(false);
                return path;
            }
            catch (Exception ex) when (Unavailable(ex)) { }
        }
        return null;
    }

    private static string? Previous(UpdateReceipt receipt)
    {
        if (receipt.From != null) return receipt.From;
        if (string.IsNullOrEmpty(receipt.Backup)) return null;
        var folder = Path.GetFileName(Path.GetDirectoryName(receipt.Backup)) ?? "";
        var match = Regex.Match(folder, @"^\d{8}-\d{6}-(\d+\.\d+\.\d+)-[0-9a-fA-F]{8}$");
        return match.Success ? match.Groups[1].Value : null;
    }

    internal static async Task<Retained?> AfterInstallAsync(string workspace, Version running, CancellationToken token)
    {
        var existing = Read(workspace);
        var result = Path.Combine(PackageChecks.UpdatesRoot(workspace), "last-result.json");
        PackageChecks.NoLinks(result);
        if (!File.Exists(result) || new FileInfo(result).Length > 16384 || LocalStorage.Updating()) return existing;
        var receipt = JsonSerializer.Deserialize(File.ReadAllText(result), UpdateJson.Default.UpdateReceipt);
        if (receipt?.Status != "Installed" || receipt.Version != running.ToString() || string.IsNullOrEmpty(receipt.Log)) return existing;
        var job = Path.GetFileName(Path.GetDirectoryName(receipt.Log));
        if (!Guid.TryParseExact(job, "N", out _)) return existing;
        if (existing?.ReceiptJob == job && existing.Skipped == 0) return existing;
        var latest = PackageChecks.JobFolder(workspace, job!);
        if (!PackageChecks.SamePath(receipt.Log, Path.Combine(latest, "installer.log")) ||
            !Finished(workspace).Contains(latest, StringComparer.OrdinalIgnoreCase)) return existing;
        var from = Previous(receipt);
        if (from == null || PackageChecks.VersionOf(from) >= running) return existing;
        var rollback = Legacy(from) ?? receipt.PreviousAsset;
        if (rollback?.Version != from || rollback.Sha256 == null) return existing;
        var keep = await FindAsync(workspace, rollback, token).ConfigureAwait(false);
        if (keep == null || LocalStorage.Updating()) return existing;
        // Pin the verified file before deleting any other cache entry.
        using var pinned = File.Open(keep, FileMode.Open, FileAccess.Read, FileShare.Read);
        await PackageChecks.VerifyAsync(keep, rollback, true, token).ConfigureAwait(false);
        var retained = new Retained(job!, Path.GetFileName(Path.GetDirectoryName(keep))!, rollback,
            existing?.ReceiptJob == job ? existing.Removed : 0, 1);
        Save(workspace, retained);
        long removed = retained.Removed;
        int skipped = 0;
        foreach (var dir in Finished(workspace))
        {
            token.ThrowIfCancellationRequested();
            if (LocalStorage.Updating()) { skipped++; break; }
            try
            {
                var log = Path.Combine(dir, "installer.log");
                PackageChecks.NoLinks(log);
                using var closed = File.Open(log, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (File.GetLastWriteTimeUtc(log) > receipt.At.UtcDateTime) continue;
                foreach (var file in new DirectoryInfo(dir).EnumerateFiles())
                {
                    if (PackageChecks.SamePath(file.FullName, keep) || file.Attributes.HasFlag(FileAttributes.ReparsePoint)
                        || file.LastWriteTimeUtc > receipt.At.UtcDateTime) continue;
                    if (file.Name is not ("AssetStucked.UpdateHelper.exe" or "NodeLedger.UpdateHelper.exe")
                        && (!LocalStorage.TryInstaller(file.Name, out var version) || version > running)) continue;
                    try
                    {
                        PackageChecks.NoLinks(file.FullName);
                        long bytes = file.Length;
                        using var handle = File.OpenHandle(file.FullName, FileMode.Open, FileAccess.Read, FileShare.None, FileOptions.DeleteOnClose);
                        removed += bytes;
                    }
                    catch (Exception ex) when (Unavailable(ex)) { skipped++; }
                }
            }
            catch (Exception ex) when (Unavailable(ex)) { skipped++; }
        }
        retained = retained with { Removed = removed, Skipped = skipped };
        Save(workspace, retained);
        return retained;
    }
}
