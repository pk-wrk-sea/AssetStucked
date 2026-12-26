using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32.SafeHandles;

namespace NodeLedger.Updates;

internal sealed record ReleaseAsset(string Version, string File, long Bytes, string Sha256, int InventorySchema, string Notes);
internal sealed record UpdateJob(string Id, string Workspace, int ParentId, long ParentStartUtc, string ParentPath, string From,
    ReleaseAsset Release, bool AcknowledgeUnsigned, string? Backup, ReleaseAsset? PreviousAsset = null);
internal sealed record UpdateReceipt(string Version, string Status, string Details, string? Backup, string? Log, DateTimeOffset At, string? From = null, ReleaseAsset? PreviousAsset = null);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(UpdateJob))]
[JsonSerializable(typeof(UpdateReceipt))]
[JsonSerializable(typeof(ReleaseAsset))]
internal partial class UpdateJson : JsonSerializerContext { }

internal static class PackageChecks
{
    public const long MaxBytes = 256L * 1024 * 1024;
    public static readonly Guid Family = new("8c1cac8d-cabb-46c6-9168-45b07f465368");
    public static readonly Version First = new(0, 2, 0);
    public static string Workspace => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NodeLedger");
    // Old clients pin the original file, MSI identity and executable. 0.9.6 understands both release families.
    public static readonly Version Rebrand = new(0, 9, 7);
    public static string ProductFor(Version version) => version < Rebrand ? "NodeLedger" : "AssetStucked";
    public static string InstallerFor(Version version) => $"{ProductFor(version)}-{version}-win-x64.msi";
    public static string InstalledExe(Version version)
    {
        string name = ProductFor(version);
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", name, name + ".exe");
    }
    public static IEnumerable<string> InstallPaths => new[] { InstalledExe(Rebrand), InstalledExe(First) };
    public static string UpdatesRoot(string workspace) => Path.Combine(workspace, "updates");
    public static string JobFolder(string workspace, string id) => Path.Combine(UpdatesRoot(workspace), "jobs", Guid.ParseExact(id, "N").ToString("N"));
    public static string InstallerPath(UpdateJob job) => Path.Combine(JobFolder(job.Workspace, job.Id), job.Release.File);

    public static Version VersionOf(string value)
    {
        if (!Version.TryParse(value, out var number) || number.Build < 0 || number.Revision == 0
            || number.Major > 255 || number.Minor > 255 || number.Build > 65535 || number.Revision > 65535
            || number.ToString() != value)
            throw new InvalidDataException("The release version must have three numeric parts and may include a positive revision.");
        return number;
    }

    public static Version ApplicationVersion(string path)
    {
        var info = FileVersionInfo.GetVersionInfo(path);
        var version = info.FilePrivatePart == 0
            ? new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart)
            : new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart, info.FilePrivatePart);
        if (info.ProductName != ProductFor(version)) throw new InvalidDataException("The executable does not match this application.");
        return version;
    }

    public static void Validate(ReleaseAsset asset)
    {
        var version = VersionOf(asset.Version);
        if (version < First || asset.File != InstallerFor(version) || asset.Bytes is < 1 or > MaxBytes
            || asset.Sha256.Length != 64 || !asset.Sha256.All(Uri.IsHexDigit) || asset.InventorySchema != 1)
            throw new InvalidDataException("The catalog entry has an unsupported version, installer name, size, SHA-256, or inventory schema.");
    }

    public static bool SamePath(string left, string right) => Path.GetFullPath(left).Equals(Path.GetFullPath(right), StringComparison.OrdinalIgnoreCase);

    public static void NoLinks(string path, bool allowCloud = false)
    {
        for (string? current = Path.GetFullPath(path); current is not null; current = Path.GetDirectoryName(current))
        {
            try
            {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0 && !(allowCloud && IsCloudPlaceholder(current)))
                    throw new IOException("The update source or workspace contains a Windows reparse point.");
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
    }

    private static bool IsCloudPlaceholder(string path)
    {
        const uint openExisting = 3;
        const uint openReparsePoint = 0x00200000;
        const uint backupSemantics = 0x02000000;
        using var handle = CreateFile(path, 0, 7, 0, openExisting, openReparsePoint | backupSemantics, 0);
        return !handle.IsInvalid && GetFileInformationByHandleEx(handle, 9, out var info, 8)
            && (info.Tag & 0xFFFF0FFF) == 0x9000001A;
    }

    public static async Task<(bool Signed, Guid ProductCode)> VerifyAsync(string file, ReleaseAsset release, bool allowUnsigned, CancellationToken token, bool allowCloud = false)
    {
        Validate(release);
        NoLinks(file, allowCloud);
        await using var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, FileOptions.Asynchronous);
        if (input.Length != release.Bytes || !CryptographicOperations.FixedTimeEquals(
                await SHA256.HashDataAsync(input, token).ConfigureAwait(false), Convert.FromHexString(release.Sha256)))
            throw new InvalidDataException("Installer SHA-256 or file size does not match the selected catalog entry.");
        var identity = ReadIdentity(file, release);
        uint trust = CheckTrust(file);
        if (trust == 0x800B0100 && !allowUnsigned) throw new InvalidDataException("Acknowledge this unsigned installer before continuing.");
        if (trust != 0 && trust != 0x800B0100) throw new InvalidDataException($"Windows rejected the installer signature (0x{trust:X8}).");
        return (trust == 0, identity);
    }

    private static Guid ReadIdentity(string file, ReleaseAsset release)
    {
        Require(MsiOpenDatabase(file, 0, out uint database));
        try
        {
            Require(MsiGetSummaryInformation(database, null, 0, out uint summary));
            try
            {
                uint length = 127;
                var value = new StringBuilder(128);
                Require(MsiSummaryInfoGetProperty(summary, 7, out _, out _, 0, value, ref length));
                if (!value.ToString().StartsWith("x64;", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("The installer is not a Windows x64 package.");
            }
            finally { MsiCloseHandle(summary); }

            string expected = ProductFor(VersionOf(release.Version));
            if (Property(database, "ProductName") != expected || Property(database, "Manufacturer") != expected
                || !Guid.TryParse(Property(database, "UpgradeCode"), out var family) || family != Family
                || Property(database, "ProductVersion") != release.Version || Property(database, "NODELEDGERINVENTORYSCHEMA") != "1"
                || Property(database, "NODELEDGERUPDATES") != "1" || Property(database, "ALLUSERS") != ""
                || !Guid.TryParse(Property(database, "ProductCode"), out var product))
                throw new InvalidDataException("Installer identity, version, installation scope, or inventory schema does not match this application.");
            return product;
        }
        finally { MsiCloseHandle(database); }
    }

    private static string Property(uint database, string name)
    {
        Require(MsiDatabaseOpenView(database, $"SELECT `Value` FROM `Property` WHERE `Property` = '{name}'", out uint view));
        try
        {
            Require(MsiViewExecute(view, 0));
            uint status = MsiViewFetch(view, out uint record);
            if (status == 259) return "";
            Require(status);
            try
            {
                uint length = 127;
                var value = new StringBuilder(128);
                Require(MsiRecordGetString(record, 1, value, ref length));
                return value.ToString();
            }
            finally { MsiCloseHandle(record); }
        }
        finally { MsiCloseHandle(view); }
    }

    private static void Require(uint status)
    {
        if (status != 0) throw new InvalidDataException($"Windows Installer could not read the package metadata (error {status}).");
    }

    // WinVerifyTrust pattern used by NetStucked. Accept unsigned only for TRUST_E_NOSIGNATURE.
    private static uint CheckTrust(string path)
    {
        var file = new TrustFile { Size = (uint)Marshal.SizeOf<TrustFile>(), Path = path };
        nint pointer = Marshal.AllocHGlobal(Marshal.SizeOf<TrustFile>());
        Marshal.StructureToPtr(file, pointer, false);
        var data = new TrustData { Size = (uint)Marshal.SizeOf<TrustData>(), Ui = 2, UnionChoice = 1, File = pointer, StateAction = 1, Flags = 0x1000 | 0x80 };
        Guid action = new("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");
        try { return WinVerifyTrust(new nint(-1), ref action, ref data); }
        finally
        {
            data.StateAction = 2;
            _ = WinVerifyTrust(new nint(-1), ref action, ref data);
            Marshal.DestroyStructure<TrustFile>(pointer);
            Marshal.FreeHGlobal(pointer);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TrustFile { public uint Size; [MarshalAs(UnmanagedType.LPWStr)] public string Path; public nint Handle; public nint Subject; }
    [StructLayout(LayoutKind.Sequential)]
    private struct TrustData { public uint Size; public nint Policy; public nint Sip; public uint Ui; public uint Revocation; public uint UnionChoice; public nint File; public uint StateAction; public nint State; public nint Url; public uint Flags; public uint Context; public nint Signature; }
    [StructLayout(LayoutKind.Sequential)]
    private struct AttributeTagInfo { public uint Attributes; public uint Tag; }

    [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(string file, uint access, uint share, nint security, uint creation, uint flags, nint template);
    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass, out AttributeTagInfo information, uint size);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern uint WinVerifyTrust(nint window, ref Guid action, ref TrustData data);
    [DllImport("msi.dll", EntryPoint = "MsiOpenDatabaseW", CharSet = CharSet.Unicode)]
    private static extern uint MsiOpenDatabase(string file, nint persist, out uint handle);
    [DllImport("msi.dll", EntryPoint = "MsiDatabaseOpenViewW", CharSet = CharSet.Unicode)]
    private static extern uint MsiDatabaseOpenView(uint database, string query, out uint view);
    [DllImport("msi.dll")]
    private static extern uint MsiViewExecute(uint view, uint record);
    [DllImport("msi.dll")]
    private static extern uint MsiViewFetch(uint view, out uint record);
    [DllImport("msi.dll", EntryPoint = "MsiRecordGetStringW", CharSet = CharSet.Unicode)]
    private static extern uint MsiRecordGetString(uint record, uint field, StringBuilder value, ref uint length);
    [DllImport("msi.dll", EntryPoint = "MsiGetSummaryInformationW", CharSet = CharSet.Unicode)]
    private static extern uint MsiGetSummaryInformation(uint database, string? path, uint updateCount, out uint summary);
    [DllImport("msi.dll", EntryPoint = "MsiSummaryInfoGetPropertyW", CharSet = CharSet.Unicode)]
    private static extern uint MsiSummaryInfoGetProperty(uint summary, uint property, out uint type, out int number, nint time, StringBuilder value, ref uint length);
    [DllImport("msi.dll")]
    private static extern uint MsiCloseHandle(uint handle);
    [DllImport("msi.dll", EntryPoint = "MsiQueryProductStateW", CharSet = CharSet.Unicode)]
    internal static extern int MsiQueryProductState(string product);
}
