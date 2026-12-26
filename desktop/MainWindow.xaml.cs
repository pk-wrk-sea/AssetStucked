using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;
using NodeLedger.Updates;

namespace NodeLedger;

public partial class MainWindow : Window
{
    private readonly CancellationTokenSource _lifetime = new();
    private Process? _backend;
    private Mutex? _instance;
    private Uri? _origin;
    private bool _closing;
    private bool _closed;
    private string _workspace = "";
    private UpdateService? _updates;
    private Task? _cacheMaintenance;
    private CancellationTokenSource? _updateOperation;
    private (WindowStyle Style, ResizeMode Resize, WindowState State)? _fullscreenRestore;

    public MainWindow() => InitializeComponent();

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        Loaded -= OnLoaded;
        try
        {
            var profile = Environment.GetEnvironmentVariable("NODELEDGER_TEST_PROFILE");
            _workspace = profile is { Length: > 0 } && Path.IsPathFullyQualified(profile)
                ? profile
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NodeLedger");
            if (profile is null)
            {
                _instance = new Mutex(true, @"Local\NodeLedger.Desktop.6052E212-3E15-4B17-910D-70ED6C811814", out var first);
                if (!first)
                {
                    MessageBox.Show("The app is already open in this Windows session.", Title, MessageBoxButton.OK, MessageBoxImage.Information);
                    Close();
                    return;
                }
            }

            CoreWebView2Environment.GetAvailableBrowserVersionString();
            Directory.CreateDirectory(_workspace);
            _updates = new UpdateService(_workspace);
            _origin = await StartBackendAsync(_lifetime.Token);
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(_workspace, "WebView2"));
            if (_closing) return;
            await Browser.EnsureCoreWebView2Async(environment);
            if (_closing) return;
            var core = Browser.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.NavigationStarting += (_, args) => args.Cancel = !IsLocal(args.Uri);
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += OnDownloadStarting;
            core.WebMessageReceived += OnWebMessage;
            core.NavigationCompleted += (_, args) =>
            {
                if (args.IsSuccess && !_closing)
                {
                    core.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "current-display", zoom = _display.Zoom, compact = _display.Compact }));
                    Startup.Visibility = Visibility.Collapsed;
                    Browser.Visibility = Visibility.Visible;
                }
                else if (!_closing) Startup.Text = "AssetStucked could not open the local workspace.";
            };
            await LoadDisplayAsync();
            if (!_closing) core.Navigate(_origin.AbsoluteUri);
        }
        catch (OperationCanceledException) when (_closing) { }
        catch (WebView2RuntimeNotFoundException)
        {
            Startup.Text = "Microsoft Edge WebView2 Runtime is required. Install it, then reopen the app.";
        }
        catch (Exception error)
        {
            if (!_closing)
            {
                Startup.Text = $"Unable to open AssetStucked. {error.Message}";
                await StopBackendAsync();
            }
        }
    }

    private void SetTopologyFullscreen(bool enabled)
    {
        if (enabled)
        {
            if (_fullscreenRestore.HasValue) return;
            _fullscreenRestore = (WindowStyle, ResizeMode, WindowState);
            WindowState = WindowState.Normal;
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            WindowState = WindowState.Maximized;
        }
        else if (_fullscreenRestore is { } saved)
        {
            _fullscreenRestore = null;
            WindowState = WindowState.Normal;
            WindowStyle = saved.Style;
            ResizeMode = saved.Resize;
            WindowState = saved.State;
        }
    }

    private async Task<Uri> StartBackendAsync(CancellationToken shutdown)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(shutdown);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        var root = AppContext.BaseDirectory;
        var processInfo = new ProcessStartInfo(Path.Combine(root, "Runtime", "python.exe"))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Path.Combine(root, "Application"),
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in new[] { "-B", "-u", "app.pyc", "--brand", "nodeledger", "--port", "0", "--no-browser", "--desktop",
                                          "--version", PackageChecks.ApplicationVersion(Environment.ProcessPath!).ToString(),
                                          "--data", Path.Combine(_workspace, "assets.json") })
            processInfo.ArgumentList.Add(argument);
        var child = new Process { StartInfo = processInfo };
        _backend = child;
        child.Start();
        child.BeginErrorReadLine();
        var ready = await child.StandardOutput.ReadLineAsync(deadline.Token);
        var address = ready?.Split('|', StringSplitOptions.TrimEntries).ElementAtOrDefault(1);
        if (!Uri.TryCreate(address, UriKind.Absolute, out var endpoint) || endpoint.Scheme != Uri.UriSchemeHttp || endpoint.Host != "127.0.0.1")
            throw new InvalidOperationException("The local application service did not start.");
        return endpoint;
    }

    private bool IsLocal(string address) => _origin is { } origin
        && Uri.TryCreate(address, UriKind.Absolute, out var source)
        && source.Scheme == origin.Scheme && source.Host == origin.Host && source.Port == origin.Port;

    private async void OnDownloadStarting(object? sender, CoreWebView2DownloadStartingEventArgs args)
    {
        args.Handled = true;
        string address = args.DownloadOperation.Uri;
        string filename = Path.GetFileName(args.ResultFilePath);
        if (_closing || !address.StartsWith("blob:", StringComparison.Ordinal) || !IsLocal(address[5..])
            || Path.GetExtension(filename).ToLowerInvariant() is not (".xlsx" or ".csv" or ".txt"))
        {
            args.Cancel = true;
            return;
        }

        var deferral = args.GetDeferral();
        try
        {
            await System.Windows.Threading.Dispatcher.Yield();
            if (_closing)
            {
                args.Cancel = true;
                return;
            }

            var picker = new SaveFileDialog
            {
                Title = "Save export",
                FileName = filename,
                DefaultExt = Path.GetExtension(filename),
                AddExtension = true,
                Filter = Path.GetExtension(filename).ToLowerInvariant() switch
                {
                    ".csv" => "CSV UTF-8 (*.csv)|*.csv",
                    ".txt" => "Text file (*.txt)|*.txt",
                    _ => "Excel workbook (*.xlsx)|*.xlsx",
                },
                OverwritePrompt = true,
                CheckPathExists = true,
                RestoreDirectory = true,
            };
            if (picker.ShowDialog(this) is true) args.ResultFilePath = picker.FileName;
            else args.Cancel = true;
        }
        finally { deferral.Complete(); }
    }

    private async void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (_closing || !IsLocal(args.Source)) return;
        using var message = JsonDocument.Parse(args.WebMessageAsJson);
        var root = message.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("type", out var kind)
            || kind.ValueKind != JsonValueKind.String
            || !root.TryGetProperty("id", out var request) || request.ValueKind != JsonValueKind.String
            || !Guid.TryParse(request.GetString(), out var id)) return;
        string? action = kind.GetString();
        if (action == "workspace-ready" && _updates is { } service)
        {
            if (_updateOperation == null)
                _cacheMaintenance ??= Task.Run(() => service.MaintainCacheAsync(_lifetime.Token));
            return;
        }
        if (action == "display-options")
        {
            ChangeDisplay(root);
            return;
        }
        if (action == "display-mode")
        {
            var mode = Text(root, "mode");
            if (mode is not ("dark" or "light")) return;
            // Use the desktop theme for the native title bar and owned WPF dialog.
#pragma warning disable WPF0001
            ThemeMode = mode == "dark" ? System.Windows.ThemeMode.Dark : System.Windows.ThemeMode.Light;
#pragma warning restore WPF0001
            return;
        }
        if (action == "topology-fullscreen")
        {
            if (!root.TryGetProperty("enabled", out var fullscreen) ||
                fullscreen.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
            SetTopologyFullscreen(fullscreen.GetBoolean());
            Browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(
                new { type = "topology-fullscreen", id, enabled = _fullscreenRestore.HasValue }));
            return;
        }
        if (action == "show-capture")
        {
            string? error = null;
            try { ShowCapture(Text(root, "folder"), Text(root, "file")); }
            catch (Exception ex) when (ex is IOException or ArgumentException or COMException)
            {
                error = "The exported file could not be selected in File Explorer. Check that it still exists.";
            }
            if (!_closing) Browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "show-capture", id, error }));
            return;
        }
        if (action is not "browse")
        {
            if (action?.StartsWith("update-", StringComparison.Ordinal) is true) await OnUpdateMessageAsync(action, id, root);
            return;
        }
        var picker = new OpenFolderDialog { Title = "Choose a config output folder", Multiselect = false };
        if (root.TryGetProperty("folder", out var start) && start.ValueKind == JsonValueKind.String
            && start.GetString() is { } path && Path.IsPathFullyQualified(path) && Directory.Exists(path))
            picker.InitialDirectory = path;
        var folder = picker.ShowDialog(this) is true ? picker.FolderName : "";
        if (!_closing) Browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "folder", id, folder }));
    }

    private static void ShowCapture(string folder, string file)
    {
        if (!Path.IsPathFullyQualified(folder) || Path.GetFileName(file) != file ||
            Path.GetExtension(file) is not (".txt" or ".json"))
            throw new ArgumentException("Invalid capture path.");
        var path = Path.GetFullPath(Path.Combine(folder, file));
        if (!File.Exists(path)) throw new FileNotFoundException();
        nint item = 0;
        try
        {
            Marshal.ThrowExceptionForHR(SHParseDisplayName(path, 0, out item, 0, out _));
            Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(item, 0, 0, 0));
        }
        finally { if (item != 0) Marshal.FreeCoTaskMem(item); }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHParseDisplayName(string name, nint bindContext, out nint item, uint attributes, out uint returnedAttributes);

    [DllImport("shell32.dll", ExactSpelling = true)]
    private static extern int SHOpenFolderAndSelectItems(nint item, uint count, nint children, uint flags);

    private async Task OnUpdateMessageAsync(string action, Guid id, JsonElement data)
    {
        void Send(object payload)
        {
            if (!_closing) Browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(payload, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        }
        if (action == "update-cancel")
        {
            if (_updateCanCancel) _updateOperation?.Cancel();
            Send(new { type = "update", id });
            return;
        }
        if (_updateOperation is not null || _updates is not { } updates)
        {
            Send(new { type = "update", id, error = "Another update operation is running." });
            return;
        }
        using var operation = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        _updateOperation = operation;
        try
        {
            var token = operation.Token;
            if (_cacheMaintenance != null) await _cacheMaintenance.WaitAsync(token);
            string? chosen = null;
            switch (action)
            {
                case "update-info":
                case "update-storage":
                    await Task.Run(() => updates.ReadStorage(token), token);
                    break;
                case "update-clean":
                    var selectedJobs = data.GetProperty("jobs").EnumerateArray()
                        .Select(item => item.GetString() ?? "").ToHashSet(StringComparer.Ordinal);
                    if (selectedJobs.Count == 0) throw new InvalidOperationException("Choose an installer first.");
                    await Task.Run(() => updates.ReadStorage(token, selectedJobs), token);
                    break;
                case "update-pick":
                    var picker = new OpenFileDialog { Title = "Choose the release catalog", Filter = "Release catalog (*.json)|*.json", CheckFileExists = true };
                    chosen = picker.ShowDialog(this) is true ? picker.FileName : null;
                    break;
                case "update-check":
                    _updateCanCancel = true;
                    var source = Text(data, "source");
                    await Task.Run(() => updates.CheckAsync(source, token), token);
                    break;
                case "update-open-release":
                    var page = updates.ReleasePage(Text(data, "version"));
                    Process.Start(new ProcessStartInfo(page) { UseShellExecute = true });
                    break;
                case "update-rollback":
                    updates.SelectRollback();
                    break;
                case "update-github":
                    _updateCanCancel = true;
                    await Task.Run(() => updates.CheckGitHubAsync(token), token);
                    break;
                case "update-stage":
                    _updateCanCancel = true;
                    var selection = Text(data, "version");
                    await Task.Run(() => updates.StageAsync(selection, token), token);
                    break;
                case "update-discard":
                    await Task.Run(updates.Discard, token);
                    break;
                case "update-apply":
                    string version = Text(data, "version");
                    bool unsigned = data.TryGetProperty("unsigned", out var check) && check.ValueKind == JsonValueKind.True;
                    updates.CanApply(version, unsigned);
                    await QuiesceAndApplyAsync(updates, version, unsigned, token);
                    Send(new { type = "update", id, closing = true });
                    Close();
                    return;
                default: throw new InvalidDataException("Unsupported update command.");
            }
            var snapshot = await Task.Run(updates.Snapshot, token);
            Send(new { type = "update", id, chosen, snapshot });
        }
        catch (OperationCanceledException)
        {
            Send(new { type = "update", id, error = operation.IsCancellationRequested ? "Update preparation cancelled." : "The update source timed out." });
        }
        catch (Exception error) when (error is IOException or HttpRequestException or JsonException or InvalidOperationException or ArgumentException or FormatException or TimeoutException or KeyNotFoundException or UnauthorizedAccessException or Win32Exception)
        {
            Send(new { type = "update", id, error = error.Message });
        }
        finally { _updateCanCancel = false; _updateOperation = null; }
    }

    private bool _updateCanCancel;

    private static string Text(JsonElement data, string name) => data.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
        ? value.GetString() ?? "" : "";

    private async Task QuiesceAndApplyAsync(UpdateService updates, string version, bool unsigned, CancellationToken token)
    {
        if (_backend is not { HasExited: false } backend) throw new IOException("The inventory service is unavailable.");
        await backend.StandardInput.WriteLineAsync("quiesce");
        // The control pipe is serialized and the service already owns the current workspace.
        var ready = await backend.StandardOutput.ReadLineAsync(token);
        if (ready != "ready")
            throw new IOException(ready == "busy" ? "Finish or cancel the active Ping or Collector job before installing."
                : ready == "captures" ? "Save completed config captures before installing." : "The inventory service could not prepare for shutdown.");
        try { await Task.Run(() => updates.HandOffAsync(version, unsigned, token), token); }
        catch when (!_closing)
        {
            await backend.StandardInput.WriteLineAsync("resume");
            await backend.StandardOutput.ReadLineAsync(token);
            throw;
        }
    }

    private async void OnClosing(object? sender, CancelEventArgs e)
    {
        if (_closed) return;
        e.Cancel = true;
        if (_closing) return;
        _closing = true;
        _lifetime.Cancel();

        if (_cacheMaintenance != null) await _cacheMaintenance;
        await _displayPending;
        Browser.Dispose();
        await StopBackendAsync();
        _updates?.Dispose();
        _instance?.Dispose();
        _closed = true;
        Close();
    }

    private async Task StopBackendAsync()
    {
        var process = Interlocked.Exchange(ref _backend, null);
        if (process is null) return;
        using (process)
        {
            try
            {
                if (process.HasExited) return;
                process.StandardInput.Close();
                using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(4));
                await process.WaitForExitAsync(limit.Token);
            }
            catch (OperationCanceledException)
            {
                try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
                catch (InvalidOperationException) { }
                await process.WaitForExitAsync();
            }
            catch (InvalidOperationException) { }
        }
    }
}
