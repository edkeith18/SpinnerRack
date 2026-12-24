using Microsoft.JSInterop;
using SharpCompress.Archives;
using SharpCompress.Common;
using System.Diagnostics;
using static SpinnerRack.Services.ArchiveRules;

namespace SpinnerRack.Services;

public record PageImage(string Name, string Url);

public class ComicArchiveService(IJSRuntime js)
{
    public const int MaxArchiveBytes = ArchiveRules.MaxArchiveBytes;

    public async Task<List<PageImage>> Open(Stream input, long sizeInBytes, Action<int, int> progress)
    {
        if (sizeInBytes > MaxArchiveBytes)
            throw new InvalidDataException("Choose an archive under 128 MiB.");
        using var archive = new MemoryStream((int)sizeInBytes);
        await input.CopyToAsync(archive);
        var bytes = archive.GetBuffer();
        if (Signature(bytes.AsSpan(0, (int)archive.Length)) is null)
            throw new InvalidDataException("Choose a ZIP or RAR comic.");

        archive.Position = 0;
        // The entry list uses the ZIP directory or seekable RAR headers, without opening page streams.
        using var book = ArchiveFactory.OpenArchive(archive);
        var slice = Stopwatch.StartNew();
        int entries = 0;
        var entriesToRead = new List<IArchiveEntry>();
        long declared = 0;
        foreach (var entry in book.Entries)
        {
            if (++entries > MaxEntries || entry.Size > MaxEntryBytes || entry.IsEncrypted)
                throw new InvalidDataException("Too many entries, an oversized file or an encrypted archive.");
            if ((declared += Math.Max(0, entry.Size)) > MaxExtractedBytes)
                throw new InvalidDataException("Comic exceeds the extraction limits.");
            if (IsPage(entry)) entriesToRead.Add(entry);
            if (entries % 64 == 0 && slice.ElapsedMilliseconds >= 8)
            {
                await js.InvokeVoidAsync("rack.yield");
                slice.Restart();
            }
        }
        int totalPages = entriesToRead.Count;
        if (totalPages == 0) throw new InvalidDataException("No JPEG pages found.");
        // Seekable entries can be read cover-first. Solid archives must stay sequential.
        var order = Enumerable.Range(0, totalPages)
            .OrderBy(i => NaturalKey(entriesToRead[i].Key!.Replace('\\', '/')), StringComparer.OrdinalIgnoreCase)
            .ToArray();
        progress(0, totalPages);
        var pages = new List<PageImage>(totalPages);
        var buffer = new byte[65536];
        using var page = new MemoryStream();
        long total = 0;

        async Task Process(Stream stream, int? index)
        {
            page.SetLength(0);
            long size = 0;
            int count;
            while ((count = stream.Read(buffer)) > 0)
            {
                size += count;
                total += count;
                if (size > MaxEntryBytes || total > MaxExtractedBytes)
                    throw new InvalidDataException("Comic exceeds the extraction limits.");
                if (index.HasValue) page.Write(buffer, 0, count);
                if (slice.ElapsedMilliseconds >= 8)
                {
                    await js.InvokeVoidAsync("rack.yield");
                    slice.Restart();
                }
            }
            if (index is not int i) return;
            var url = await js.InvokeAsync<string>("rack.image", page.ToArray(), i == order[0]);
            pages.Add(new(entriesToRead[i].Key!.Replace('\\', '/'), url));
            progress(pages.Count, totalPages);
        }

        try
        {
            if (book.IsSolid)
            {
                // Every file contributes to the decompression dictionary, even non-pages.
                using var reader = book.ExtractAllEntries();
                while (reader.MoveToNextEntry())
                {
                    if (reader.Entry.IsDirectory) continue;
                    using var stream = reader.OpenEntryStream();
                    await Process(stream, IsPage(reader.Entry) ? pages.Count : null);
                }
            }
            else
            {
                foreach (int i in order)
                {
                    using var stream = entriesToRead[i].OpenEntryStream();
                    await Process(stream, i);
                }
            }
            if (pages.Count != totalPages)
                throw new InvalidDataException("The archive did not contain all expected pages.");
            return book.IsSolid ? order.Select(i => pages[i]).ToList() : pages;
        }
        catch
        {
            await Release(pages);
            throw;
        }
    }

    public ValueTask Release(List<PageImage> pages) =>
        js.InvokeVoidAsync("rack.release", (object)pages.Select(p => p.Url).ToArray());
}
