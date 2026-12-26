using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;

namespace NodeLedger.Updates;

internal static class LocalStorage
{
    internal sealed record Candidate(string Id, string Version, long Bytes, DateTime Saved);
    internal sealed record Usage(long App, long Inventory, long Captures, long History, long Browser,
        long Updates, long Backups, List<Candidate> Eligible, int Skipped, long Removed, int Deleted);

    // Only finished installation jobs have installer.log. Never accept a path from the webview.
    private static readonly Regex Installer = new(@"^(?:NodeLedger|AssetStucked)-(\d+\.\d+\.\d+(?:\.\d+)?)-win-x64\.msi$",
        RegexOptions.CultureInvariant);

    internal static bool TryInstaller(string name, out Version? version)
    {
        var match = Installer.Match(name);
        version = null;
        return match.Success && Version.TryParse(match.Groups[1].Value, out version)
            && version.ToString() == match.Groups[1].Value && name == PackageChecks.InstallerFor(version);
    }

    internal static bool Updating()
    {
        var helpers = Process.GetProcessesByName("NodeLedger.UpdateHelper").Concat(Process.GetProcessesByName("AssetStucked.UpdateHelper")).ToArray();
        try { return helpers.Length > 0; }
        finally { foreach (var helper in helpers) helper.Dispose(); }
    }

    private static IEnumerable<(FileInfo File, Candidate Entry)> Candidates(string workspace, Version limit, string? pending)
    {
        var keep = UpdateCache.Read(workspace)?.FilePath(workspace);
        var jobs = Path.Combine(PackageChecks.UpdatesRoot(workspace), "jobs");
        if (!Directory.Exists(jobs)) yield break;
        PackageChecks.NoLinks(jobs);
        foreach (var dir in new DirectoryInfo(jobs).EnumerateDirectories())
        {
            if (!Guid.TryParseExact(dir.Name, "N", out _) || dir.Attributes.HasFlag(FileAttributes.ReparsePoint)
                || (pending != null && PackageChecks.SamePath(dir.FullName, pending))
                || !File.Exists(Path.Combine(dir.FullName, "installer.log"))) continue;
            foreach (var file in dir.EnumerateFiles("*-win-x64.msi"))
            {
                if (file.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                if ((keep != null && PackageChecks.SamePath(file.FullName, keep)) ||
                    !TryInstaller(file.Name, out var version) || version == null || version >= limit) continue;
                var key = $"{dir.Name}:{version}:{file.Length}:{file.LastWriteTimeUtc.Ticks}";
                yield return (file, new Candidate(key, version.ToString(), file.Length, file.LastWriteTimeUtc));
            }
        }
    }

    public static Usage Measure(string workspace, Version limit, string? pending, HashSet<string>? selected, CancellationToken cancellation)
    {
        var skipped = 0;
        long removed = 0;
        int deleted = 0;
        var eligible = new List<Candidate>();
        if (selected != null && Updating()) throw new InvalidOperationException("The update helper is still running.");
        try
        {
            foreach (var (file, entry) in Candidates(workspace, limit, pending))
            {
                cancellation.ThrowIfCancellationRequested();
                if (selected?.Contains(entry.Id) == true)
                {
                    try
                    {
                        PackageChecks.NoLinks(file.FullName);
                        using var log = File.Open(Path.Combine(file.DirectoryName!, "installer.log"), FileMode.Open, FileAccess.Read, FileShare.Read);
                        // Opening exclusively fails for in-use files. Only remove this one MSI on close.
                        using var handle = File.OpenHandle(file.FullName, FileMode.Open, FileAccess.Read, FileShare.None, FileOptions.DeleteOnClose);
                        removed += entry.Bytes;
                        deleted++;
                        continue;
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { skipped++; }
                }
                eligible.Add(entry);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { skipped++; }

        long[] sizes = new long[7];
        void Scan(string root, bool app)
        {
            var dirs = new Stack<DirectoryInfo>();
            dirs.Push(new DirectoryInfo(root));
            while (dirs.TryPop(out var dir))
            {
                cancellation.ThrowIfCancellationRequested();
                try
                {
                    if (dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) { skipped++; continue; }
                    foreach (var item in dir.EnumerateFileSystemInfos())
                    {
                        try
                        {
                            if (item.Attributes.HasFlag(FileAttributes.ReparsePoint)) { skipped++; continue; }
                            if (item is DirectoryInfo child) { dirs.Push(child); continue; }
                            var path = Path.GetRelativePath(root, item.FullName);
                            var group = app ? 0 : path switch
                            {
                                "assets.json" => 1,
                                _ when path.StartsWith(@"Captures\", StringComparison.OrdinalIgnoreCase) ||
                                       path.StartsWith("capture-index.", StringComparison.OrdinalIgnoreCase) => 2,
                                _ when path.StartsWith(@"WebView2\", StringComparison.OrdinalIgnoreCase) => 4,
                                _ when path.StartsWith(@"updates\backups\", StringComparison.OrdinalIgnoreCase) => 6,
                                _ when path.StartsWith(@"updates\", StringComparison.OrdinalIgnoreCase) => 5,
                                _ => 3
                            };
                            sizes[group] += ((FileInfo)item).Length;
                        }
                        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { skipped++; }
                    }
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { skipped++; }
            }
        }
        Scan(AppContext.BaseDirectory, true);
        Scan(workspace, false);
        return new Usage(sizes[0], sizes[1], sizes[2], sizes[3], sizes[4], sizes[5], sizes[6],
            eligible.OrderByDescending(c => c.Saved).ToList(), skipped, removed, deleted);
    }
}
