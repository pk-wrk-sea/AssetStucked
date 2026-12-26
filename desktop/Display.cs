using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;

namespace NodeLedger;

public partial class MainWindow
{
    private sealed record DisplayOptions(int Zoom = 90, bool Compact = true)
    {
        public static bool Valid(int zoom) => zoom is >= 80 and <= 150 && zoom % 10 == 0;
    }

    private DisplayOptions _display = new();
    private Task _displayPending = Task.CompletedTask;
    private string DisplayFile => Path.Combine(_workspace, "display.json");

    private async Task LoadDisplayAsync()
    {
        try
        {
            var settings = JsonSerializer.Deserialize<DisplayOptions>(await File.ReadAllTextAsync(DisplayFile));
            if (settings != null && DisplayOptions.Valid(settings.Zoom)) _display = settings;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { }

        if (_closing) return;
        var core = Browser.CoreWebView2;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPinchZoomEnabled = false;
        Browser.ZoomFactor = _display.Zoom / 100d;
        await core.AddScriptToExecuteOnDocumentCreatedAsync(
            "window.assetDisplay=" + JsonSerializer.Serialize(new { zoom = _display.Zoom, compact = _display.Compact }) + ";");
    }

    private void ChangeDisplay(JsonElement message)
    {
        if (!message.TryGetProperty("zoom", out var value) || value.ValueKind != JsonValueKind.Number ||
            !value.TryGetInt32(out int zoom) || !DisplayOptions.Valid(zoom) ||
            !message.TryGetProperty("compact", out var compact) ||
            compact.ValueKind is not (JsonValueKind.False or JsonValueKind.True)) return;

        var next = new DisplayOptions(zoom, compact.GetBoolean());
        if (next == _display) return;
        _display = next;
        Browser.ZoomFactor = zoom / 100d;
        _displayPending = SaveDisplayAsync(next, _displayPending);
    }

    private async Task SaveDisplayAsync(DisplayOptions next, Task previous)
    {
        await previous;
        if (next != _display) return;
        var path = DisplayFile;
        try
        {
            await File.WriteAllTextAsync(path + ".tmp", JsonSerializer.Serialize(next));
            File.Move(path + ".tmp", path, true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            if (!_closing) Browser.CoreWebView2.PostWebMessageAsJson("{\"type\":\"display-save-error\"}");
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorBounds
    {
        public int Size;
        public int Left, Top, Right, Bottom;
        public int WorkLeft, WorkTop, WorkRight, WorkBottom;
        public uint Flags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")]
    private static extern bool GetWorkArea(IntPtr monitor, ref MonitorBounds info);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        FitDisplay(true);
        DpiChanged += (_, _) => Dispatcher.InvokeAsync(() => FitDisplay(false));
        StateChanged += (_, _) => { if (WindowState == WindowState.Normal) Dispatcher.InvokeAsync(() => FitDisplay(false)); };
    }

    private void FitDisplay(bool opening)
    {
        if (_closing || _fullscreenRestore.HasValue || WindowState != WindowState.Normal) return;
        var hwnd = new WindowInteropHelper(this).Handle;
        var bounds = new MonitorBounds { Size = Marshal.SizeOf<MonitorBounds>() };
        if (!GetWorkArea(MonitorFromWindow(hwnd, 2), ref bounds)) return;
        var workWidth = bounds.WorkRight - bounds.WorkLeft;
        var workHeight = bounds.WorkBottom - bounds.WorkTop;
        if (workWidth <= 0 || workHeight <= 0) return;
        var dpi = System.Windows.Media.VisualTreeHelper.GetDpi(this);
        MinWidth = Math.Min(500, workWidth / dpi.DpiScaleX);
        MinHeight = Math.Min(430, workHeight / dpi.DpiScaleY);
        var w = Math.Min(workWidth, (int)Math.Round((opening ? Width : ActualWidth) * dpi.DpiScaleX));
        var h = Math.Min(workHeight, (int)Math.Round((opening ? Height : ActualHeight) * dpi.DpiScaleY));
        if (w <= 0 || h <= 0) return;
        if (!opening && ActualWidth * dpi.DpiScaleX <= workWidth + 1 && ActualHeight * dpi.DpiScaleY <= workHeight + 1) return;
        SetWindowPos(hwnd, IntPtr.Zero, bounds.WorkLeft + (workWidth - w) / 2,
            bounds.WorkTop + (workHeight - h) / 2, w, h, 0x0014); // Preserve z-order and focus.
    }
}
