using Microsoft.Playwright;
using System.Text.Json;

namespace SpinnerRack.CollectionAnalyzer;

sealed class LocalImages : IAsyncDisposable
{
    readonly IPlaywright runtime;
    readonly IBrowser browser;
    IPage? page;

    LocalImages(IPlaywright runtime, IBrowser browser) => (this.runtime,this.browser) = (runtime,browser);

    public static async Task<LocalImages> Start()
    {
        var runtime = await Playwright.CreateAsync();
        try
        {
            var browser = await runtime.Chromium.LaunchAsync(new() { Headless = true });
            var images = new LocalImages(runtime, browser);
            await images.OpenPage();
            return images;
        }
        catch { runtime.Dispose(); throw; }
    }

    async Task OpenPage()
    {
        page = await browser.NewPageAsync(new() { Offline = true, AcceptDownloads = false });
        foreach (var script in new[] {"pageDetection.js", "readingLayout.js", "probe.js"})
            await page.AddScriptTagAsync(new() { Content = File.ReadAllText(Path.Combine(AppContext.BaseDirectory,script)) });
    }

    public async ValueTask DisposeAsync()
    {
        try { await browser.CloseAsync(); }
        finally { runtime.Dispose(); }
    }

    public async Task Inspect(ImageRow row, byte[] buffer, int length, CancellationToken ct)
    {
        if (page == null) await OpenPage();
        try
        {
            Metadata.Read(buffer.AsSpan(0,length), row);
            await page!.EvaluateAsync("length => {window.imageBytes = new Uint8Array(length)}", length);
            const int chunk = 512 * 1024;
            for (int offset = 0; offset < length; offset += chunk)
            {
                ct.ThrowIfCancellationRequested();
                await page.EvaluateAsync("""
                    ([offset, data]) => {
                        imageBytes.set(Uint8Array.fromBase64(data),offset)
                    }
                    """, new object[]{offset, Convert.ToBase64String(buffer, offset, Math.Min(chunk,length-offset))});
            }
            var result = await page.EvaluateAsync<JsonElement>("args => inspectImage(args)",
                new { cover = row.IsCover, supported = row.SpinnerRackSupported }).WaitAsync(TimeSpan.FromSeconds(30),ct);
            row.ImageDecodeSucceeded = result.GetProperty("decoded").GetBoolean();
            if (row.ImageDecodeSucceeded == false)
            {
                // A browser rejection alone does not prove that a TIFF, PSD, etc. is damaged.
                if (!row.SpinnerRackSupported && row.DetectedImageFormat is not
                    ("JPEG" or "PNG" or "GIF" or "WebP" or "AVIF" or "BMP")) return;
                row.ErrorCategory = "Decode";
                row.ErrorMessage = "Chromium could not decode this image.";
                return;
            }
            row.WidthPixels = result.GetProperty("width").GetInt32();
            row.HeightPixels = result.GetProperty("height").GetInt32();
            if (!row.SpinnerRackSupported) return;
            row.PageClassification = result.GetProperty("kind").GetString();
            row.LogicalPageCount = result.GetProperty("count").GetInt32();
            row.ClassificationReason = result.GetProperty("reason").GetString();
            if (result.TryGetProperty("seamScore",out var score)) row.SeamScore = score.GetDouble();
        }
        catch (Exception ex) when (ex is PlaywrightException or TimeoutException)
        {
            row.ErrorCategory = "Classification";
            row.ErrorMessage = "Local image processing failed.";
            if (!browser.IsConnected) throw;
            try { await page!.CloseAsync(); } catch (PlaywrightException) { }
            page = null;
        }
    }

    internal Task<string> Synthetic(string pattern) => page!.EvaluateAsync<string>("""
        pattern => {
            const canvas = document.createElement('canvas')
            canvas.width = pattern === 'portrait' ? 160 : 320
            canvas.height = 240
            const c = canvas.getContext('2d')
            for(let y=0;y<240;y++) {
                c.fillStyle = y%6<3 ? '#205195' : '#f5be42'
                c.fillRect(0,y,320,1)
            }
            if(pattern === 'split') {
                c.fillStyle = 'white'
                c.fillRect(154,0,12,240)
            }
            return canvas.toDataURL(pattern === 'png' ? 'image/png' : 'image/jpeg', .97).split(',')[1]
        }
        """,pattern);
}
