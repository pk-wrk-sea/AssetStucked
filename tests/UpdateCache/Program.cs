using System.Text.Json;
using NodeLedger.Updates;

if (args.Length != 1) throw new ArgumentException("Pass the published v0.9.9 MSI path.");
var source = Path.GetFullPath(args[0]);
var asset = UpdateCache.Legacy("0.9.9")!;
var running = Version.Parse("0.9.10");
var temp = Directory.CreateTempSubdirectory("AssetStucked-Cache-");
var profile = temp.FullName;
var updates = PackageChecks.UpdatesRoot(profile);
var token = CancellationToken.None;
void Check(bool ok, string label)
{
    if (!ok) throw new Exception(label);
    Console.WriteLine("PASS " + label);
}
string NewJob(bool completed = true)
{
    string folder = PackageChecks.JobFolder(profile, Guid.NewGuid().ToString("N"));
    Directory.CreateDirectory(folder);
    if (completed) File.WriteAllText(Path.Combine(folder, "installer.log"), "fixture");
    return folder;
}
string Touch(string dir, string name)
{
    Directory.CreateDirectory(dir);
    var path = Path.Combine(dir, name);
    File.WriteAllText(path, "fixture");
    return path;
}
try
{
    var latest = NewJob();
    var old = NewJob();
    var previous = NewJob();
    var keep = Path.Combine(previous, asset.File);
    var current = Touch(latest, PackageChecks.InstallerFor(running));
    var legacy = Touch(old, "NodeLedger-0.6.8-win-x64.msi");
    var duplicate = Touch(latest, asset.File);
    var helper = Touch(old, "NodeLedger.UpdateHelper.exe");
    var recentHelper = Touch(latest, "AssetStucked.UpdateHelper.exe");
    var excluded = new[] {
        Touch(NewJob(false), "AssetStucked-0.9.8-win-x64.msi"),
        Touch(Path.Combine(updates,"jobs","other"),"AssetStucked-0.9.8-win-x64.msi"),
        Touch(old,"unknown.exe"), Touch(old,"extra.msi"), Touch(old,"installer.partial"),
        Touch(old,"AssetStucked-0.9.11-win-x64.msi"),
        Touch(profile,"assets.json"), Touch(Path.Combine(profile,"Captures"),"file.dat"),
        Touch(Path.Combine(updates,"backups"),"assets.json"), Path.Combine(old,"installer.log"),
        Touch(profile,"display.json")
    };
    var backup = Touch(Path.Combine(updates,"backups","20261226-123123-0.9.9-ffffffff"),"assets.json");
    var receiptPath = Path.Combine(updates,"last-result.json");
    void Receipt(string status, string version = "0.9.10", string? from = null)
    {
        var r = new UpdateReceipt(version,status,"",backup,Path.Combine(latest,"installer.log"),DateTimeOffset.UtcNow,from,
            from == null ? null : asset);
        File.WriteAllText(receiptPath,JsonSerializer.Serialize(r,UpdateJson.Default.UpdateReceipt));
    }
    Task<UpdateCache.Retained?> Run() => UpdateCache.AfterInstallAsync(profile,running,token);
    Check(await Run() == null, "no receipt");
    File.Copy(source,keep);
    foreach (var state in new[]{"Failed","Restart required","Cancelled"})
    {
        Receipt(state);
        Check(await Run() == null && File.Exists(legacy),state);
    }
    Receipt("Installed","0.9.11");
    Check(await Run()==null && File.Exists(current), "installed version mismatch");
    Receipt("Installed",from:"0.9.10");
    Check(await Run()==null && File.Exists(helper), "reinstall");
    Receipt("Installed",from:"0.9.11");
    Check(await Run()==null && File.Exists(legacy), "downgrade");
    Receipt("Installed");
    using (var locked = File.Open(keep, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        Check(await Run()==null && File.Exists(current), "locked rollback and invalid duplicate prevent cleanup");
    var inUse = Touch(old, "AssetStucked-0.9.7-win-x64.msi");
    Receipt("Installed");
    var newer = Touch(NewJob(), "AssetStucked-0.9.8-win-x64.msi");
    File.SetLastWriteTimeUtc(newer,DateTime.UtcNow.AddMinutes(1));
    using (var locked = File.Open(inUse, FileMode.Open, FileAccess.Read, FileShare.None))
    {
        var saved = await Run();
        Check(saved?.Asset.Version=="0.9.9" && saved.Skipped==1 && File.Exists(inUse), "legacy receipt, busy MSI skipped");
    }
    Check(File.Exists(keep) && !File.Exists(current) && !File.Exists(duplicate) && !File.Exists(legacy), "only verified previous installer retained");
    Check(!File.Exists(helper) && !File.Exists(recentHelper), "old helper copies removed");
    Check(excluded.All(File.Exists) && File.Exists(backup) && File.Exists(newer), "profiles, backups, logs, unrelated, pending and newer files preserved");
    var done = await Run();
    Check(done?.Skipped==0 && !File.Exists(inUse), "busy file retried");
    Check(await Run()==done, "repeat startup does not repeat cleanup");
    var usage = LocalStorage.Measure(profile,running,null,null,token);
    Check(!usage.Eligible.Any(x=>x.Version=="0.9.9"), "manual cleanup cannot select rollback");
    var next = NewJob();
    File.Copy(keep,Path.Combine(next,asset.File));
    latest = next;
    Receipt("Installed",from:"0.9.9");
    var savedAgain = await Run();
    Check(savedAgain != null && savedAgain.ReceiptJob!=done!.ReceiptJob && File.Exists(savedAgain.FilePath(profile)), "explicit previous version and duplicate rollback");
    using var service = new UpdateService(profile);
    typeof(UpdateService).GetField("_retained", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
        .SetValue(service, savedAgain);
    service.SelectRollback();
    await service.StageAsync("0.9.9",token);
    var result = JsonSerializer.SerializeToElement(service.Snapshot(), new JsonSerializerOptions(JsonSerializerDefaults.Web));
    var staged = result.GetProperty("prepared");
    Check(staged.GetProperty("version").GetString()==asset.Version &&
        staged.GetProperty("sha256").GetString()==asset.Sha256 &&
        result.GetProperty("github").ValueKind==JsonValueKind.Null, "offline rollback prepared and verified without Setup");
    service.Discard();
    var file = savedAgain!.FilePath(profile);
    Check(File.Exists(file), "discard preserves original cache");
    File.WriteAllText(file,"not an installer");
    try { await service.StageAsync("0.9.9", token); throw new Exception("Unexpected staging"); }
    catch (InvalidDataException) { Check(File.Exists(file),"tampered rollback rejected"); }
}
finally
{
    if (temp.Parent?.FullName == Path.TrimEndingDirectorySeparator(Path.GetTempPath()) &&
        temp.Name.StartsWith("AssetStucked-Cache-",StringComparison.Ordinal)) temp.Delete(true);
}
