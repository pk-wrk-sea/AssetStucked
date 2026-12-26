using System.Diagnostics;
using System.Text.Json;
using NodeLedger.Updates;

if (args is ["--verify", var candidatePath])
{
    try
    {
        var candidate = JsonSerializer.Deserialize(await Console.In.ReadLineAsync() ?? "", UpdateJson.Default.ReleaseAsset)
            ?? throw new InvalidDataException("Release candidate missing.");
        var verified = await PackageChecks.VerifyAsync(candidatePath, candidate, true, CancellationToken.None, allowCloud: true);
        Console.WriteLine(verified.Signed ? "Signed" : "Unsigned");
        return 0;
    }
    catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
}

UpdateJob? job = null;
bool acknowledged = false;
string? installerLog = null;
try
{
    if (args.Length != 0) throw new InvalidDataException("Unsupported helper command.");
    string line = await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(15)) ?? "";
    if (line.Length > 16384) throw new InvalidDataException("Update handoff is too large.");
    job = JsonSerializer.Deserialize(line, UpdateJson.Default.UpdateJob) ?? throw new InvalidDataException("Update handoff missing.");
    PackageChecks.Validate(job.Release);
    if (!PackageChecks.SamePath(job.Workspace, PackageChecks.Workspace)) throw new InvalidDataException("The update workspace is unsupported.");
    var directory = PackageChecks.JobFolder(job.Workspace, job.Id);
    if (!PackageChecks.SamePath(Path.GetDirectoryName(Environment.ProcessPath!)!, directory))
        throw new InvalidDataException("The helper must start from its isolated job folder.");
    var path = PackageChecks.InstallerPath(job);
    PackageChecks.NoLinks(path);
    var installedExe = PackageChecks.InstalledExe(PackageChecks.VersionOf(job.Release.Version));
    foreach (var target in PackageChecks.InstallPaths) PackageChecks.NoLinks(target);
    using var parent = Process.GetProcessById(job.ParentId);
    if (parent.StartTime.ToUniversalTime().Ticks != job.ParentStartUtc || parent.MainModule?.FileName is not { } image
        || !PackageChecks.SamePath(image, job.ParentPath) || PackageChecks.ApplicationVersion(image).ToString() != job.From)
        throw new InvalidDataException("The waiting Windows process does not match the current application build.");

    // Hold the prepared MSI against modifications until Windows Installer reads it.
    await using var lockedInstaller = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
    var verified = await PackageChecks.VerifyAsync(path, job.Release, job.AcknowledgeUnsigned, CancellationToken.None);
    Console.WriteLine("ready");
    acknowledged = true;
    await parent.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60));
    foreach (var installation in PackageChecks.InstallPaths)
    foreach (var other in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(installation)))
    {
        using (other)
        {
            if (!other.HasExited && other.MainModule?.FileName is { } executable && PackageChecks.SamePath(executable, installation))
                throw new IOException("Another application instance is using the installation.");
        }
    }

    installerLog = Path.Combine(directory, "installer.log");
    var launch = new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "msiexec.exe"))
    { UseShellExecute = false, WorkingDirectory = directory };
    foreach (string argument in new[] { "/i", path, "/norestart", "/L*v", installerLog }) launch.ArgumentList.Add(argument);
    if (PackageChecks.MsiQueryProductState(verified.ProductCode.ToString("B")) == 5)
    {
        launch.ArgumentList.Add("REINSTALL=ALL");
        launch.ArgumentList.Add("REINSTALLMODE=vaums");
    }
    using var installer = Process.Start(launch) ?? throw new IOException("Windows Installer did not start.");
    await installer.WaitForExitAsync();
    if (installer.ExitCode == 3010)
    {
        SaveResult(job, "Restart required", "Windows Installer requested a restart. Open the application after restarting Windows.", installerLog);
        return 0;
    }
    if (installer.ExitCode != 0) throw new IOException($"Windows Installer returned exit code {installer.ExitCode}. See the installer log.");
    if (PackageChecks.ApplicationVersion(installedExe).ToString() != job.Release.Version)
        throw new IOException("The installed executable did not match the selected version.");
    using var restarted = Process.Start(new ProcessStartInfo(installedExe) { UseShellExecute = false })
        ?? throw new IOException("Windows could not reopen the application.");
    SaveResult(job, "Installed", "The installed version was verified and the application was restarted.", installerLog);
    return 0;
}
catch (Exception error)
{
    if (acknowledged && job is not null) SaveResult(job, "Failed", error.Message, installerLog);
    else Console.WriteLine("error " + error.Message);
    return 1;
}

static void SaveResult(UpdateJob job, string status, string details, string? log)
{
    string result = Path.Combine(PackageChecks.UpdatesRoot(job.Workspace), "last-result.json");
    PackageChecks.NoLinks(result);
    string temporary = result + "." + job.Id;
    var receipt = new UpdateReceipt(job.Release.Version, status, details, job.Backup, log, DateTimeOffset.UtcNow, job.From, job.PreviousAsset);
    File.WriteAllText(temporary, JsonSerializer.Serialize(receipt, UpdateJson.Default.UpdateReceipt));
    File.Move(temporary, result, overwrite: true);
}
