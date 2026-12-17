using Microsoft.AspNetCore.Components.Forms;
using Microsoft.JSInterop;
using SharpCompress.Readers;
using System.Text.RegularExpressions;

namespace SpinnerRack.Services;

public record PageImage(string Name, string Url);

public class ComicArchiveService(IJSRuntime js)
{
    const int MiB = 1024 * 1024;
    const int MaxPage = 32 * MiB;

    public async Task<List<PageImage>> Open(IBrowserFile file, Action<int> progress)
    {
        if (file.Size > 128 * MiB)
            throw new InvalidDataException("Choose an archive under 128 MiB.");
        using var archive = new MemoryStream((int)file.Size);
        await using var input = file.OpenReadStream(128 * MiB);
        await input.CopyToAsync(archive);
        var bytes = archive.GetBuffer();
        if (archive.Length < 4 || !(bytes.AsSpan().StartsWith("PK"u8) ||
            bytes.AsSpan().StartsWith("Rar!"u8)))
            throw new InvalidDataException("Choose a ZIP or RAR comic.");

        archive.Position = 0;
        using var reader = ReaderFactory.OpenReader(archive);
        var pages = new List<PageImage>();
        long total = 0;
        int entries = 0;
        var buffer = new byte[65536];
        using var page = new MemoryStream();
        try
        {
            while (reader.MoveToNextEntry())
            {
                var entry = reader.Entry;
                if (++entries > 4096 || entry.Size > MaxPage || entry.IsEncrypted)
                    throw new InvalidDataException("Too many entries, an oversized file or an encrypted archive.");
                if (entry.IsDirectory) continue;
                var name = entry.Key?.Replace('\\','/') ?? "";
                bool jpeg = Regex.IsMatch(name, @"\.jpe?g$", RegexOptions.IgnoreCase)
                    && !name.StartsWith("__MACOSX/") && !Path.GetFileName(name).StartsWith("._");
                page.SetLength(0);
                using var stream = reader.OpenEntryStream();
                int count;
                long size = 0;
                while ((count = stream.Read(buffer)) > 0)
                {
                    size += count;
                    total += count;
                    if (size > MaxPage || total > 256 * MiB)
                        throw new InvalidDataException("Comic exceeds the extraction limits.");
                    if (jpeg) page.Write(buffer, 0, count);
                }
                if (!jpeg) continue;
                var url = await js.InvokeAsync<string>("rack.image", page.ToArray());
                pages.Add(new(name, url));
                progress(pages.Count);
                await Task.Delay(1);
            }
            if (pages.Count == 0) throw new InvalidDataException("No JPEG pages found.");
            return pages.OrderBy(p => NaturalKey(p.Name), StringComparer.OrdinalIgnoreCase).ToList();
        }
        catch
        {
            await Release(pages);
            throw;
        }
    }

    static string NaturalKey(string path) => Regex.Replace(path, "[0-9]+", match =>
    {
        var digits = match.Value.TrimStart('0');
        return digits.Length.ToString("D10") + digits;
    });

    public ValueTask Release(List<PageImage> pages) =>
        js.InvokeVoidAsync("rack.release", (object)pages.Select(p => p.Url).ToArray());
}
