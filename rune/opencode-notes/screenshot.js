// Print the Rune client area directly so overlapping desktop windows stay out of the PNG.
const capture = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class RuneWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
}
'@
[void][RuneWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
$windows = @(Get-Process -Name opencode-desktop -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*Rune*'
})
if ($windows.Count -ne 1) { throw 'Expected one open OpenCode Rune window.' }
$hwnd = $windows[0].MainWindowHandle
if ([RuneWindow]::IsIconic($hwnd)) { throw 'Restore the Rune window before capturing it.' }
$rect = New-Object RuneWindow+Rect
if (![RuneWindow]::GetClientRect($hwnd, [ref]$rect)) { throw 'Cannot measure Rune window.' }
$bitmap = [Drawing.Bitmap]::new($rect.right, $rect.bottom, [Drawing.Imaging.PixelFormat]::Format32bppRgb)
try {
    $g = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $dc = $g.GetHdc()
        try {
            if (![RuneWindow]::PrintWindow($hwnd, $dc, 3)) { throw 'Rune window capture failed.' }
        } finally { $g.ReleaseHdc($dc) }
    } finally { $g.Dispose() }
    $blank = $true
    $first = $bitmap.GetPixel(0, 0).ToArgb()
    for ($y = 10; $y -lt $bitmap.Height -and $blank; $y += 29) {
        for ($x = 10; $x -lt $bitmap.Width; $x += 29) {
            if ($bitmap.GetPixel($x, $y).ToArgb() -ne $first) { $blank = $false; break }
        }
    }
    if ($blank) { throw 'Rune returned an empty frame. Restore the window and retry.' }
    $dir = Join-Path $env:TEMP 'opencode\Rune'
    [void][IO.Directory]::CreateDirectory($dir)
    $path = Join-Path $dir ('Rune-' + [guid]::NewGuid().ToString('N') + '.png')
    $bitmap.Save($path, [Drawing.Imaging.ImageFormat]::Png)
    @{ path = $path; width = $bitmap.Width; height = $bitmap.Height } | ConvertTo-Json -Compress
} finally { $bitmap.Dispose() }`;

async function screenshot(ctx) {
    const result = await ctx.services.Process.RunAsync({
        program: "powershell.exe", timeout: 15,
        args: ["-NoProfile", "-NonInteractive", "-Command", capture],
    });
    if (!result.ok) throw new Error(result.error || result.stderr || "Не удалось снять окно Rune.");
    return JSON.parse(result.stdout.trim());
}

module.exports = { screenshot };
