using SharpCompress.Archives;
using SharpCompress.Common;
using System.Diagnostics;
using System.Security.Cryptography;
using static SpinnerRack.Services.ArchiveRules;

namespace SpinnerRack.CollectionAnalyzer;

static class Analysis
{
    static readonly HashSet<string> Images = new(StringComparer.OrdinalIgnoreCase) {
        ".jpg",".jpeg",".jpe",".jfif",".png",".gif",".webp",".bmp",".tif",".tiff",".avif",
        ".heif",".heic",".jxl",".jp2",".ico",".svg",".psd",".tga",".apng",".dib",".wdp",".jxr",".jif",".jfi",".pjpeg",".pjp",".pcx",".ppm",".pgm",".pbm",".pnm",".svgz",".dds"
    };

    public static async Task<Result> Run(Item item, Func<Item,CancellationToken,Task<byte[]>> download,
        LocalImages images, Action analyzing, CancellationToken ct)
    {
        var result = Result.Create(item);
        var row = result.Archive;
        if (item.Size > MaxArchiveBytes)
        {
            row.Fail("ArchiveLimit","Archive exceeds the reader's 128 MiB limit.");
            return result;
        }
        var clock = Stopwatch.StartNew();
        byte[] data;
        try
        {
            data = await download(item,ct);
            row.DownloadSucceeded = true;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is HttpRequestException or IOException or OperationCanceledException)
        {
            var status = (ex as HttpRequestException)?.StatusCode;
            row.DownloadSucceeded = false;
            row.Fail(status == System.Net.HttpStatusCode.TooManyRequests ? "Throttled" : "Download",
                status == null ? "Download interrupted or timed out." : $"Graph returned HTTP {(int)status}.", null);
            return result;
        }
        finally { row.DownloadMilliseconds = clock.ElapsedMilliseconds; }

        analyzing();
        clock.Restart();
        row.ArchiveSHA256 = Convert.ToHexString(SHA256.HashData(data));
        row.DetectedArchiveFormat = Signature(data);
        row.ArchiveOpened = false;
        try
        {
            if (row.DetectedArchiveFormat == null)
            {
                row.Fail("Format","No ZIP or RAR signature.");
                return result;
            }
            using var input = new MemoryStream(data,false);
            using var book = ArchiveFactory.OpenArchive(input);
            row.DetectedArchiveFormat = book.Type.ToString().ToUpperInvariant();
            row.ArchiveOpened = true;
            await Scan(book,result,images,ct);
        }
        catch (Exception e) when (ArchiveError(e))
        {
            row.Fail(Encrypted(e) ? "Encrypted" : "Archive", $"Archive could not be processed ({e.GetType().Name}).");
        }
        finally { row.AnalysisMilliseconds = clock.ElapsedMilliseconds; }
        return result;
    }

    static bool Encrypted(Exception e) => e is SharpCompress.Common.CryptographicException ||
        e.Message.Contains("password",StringComparison.OrdinalIgnoreCase);

    static bool ArchiveError(Exception e) => e is not (OperationCanceledException or OutOfMemoryException or Microsoft.Playwright.PlaywrightException);

    static async Task Scan(IArchive book, Result result, LocalImages images, CancellationToken ct)
    {
        var row = result.Archive;
        var entries = new List<(IArchiveEntry Entry, ImageRow? Image)>();
        long declared = 0;
        foreach (var entry in book.Entries)
        {
            ct.ThrowIfCancellationRequested();
            if (entries.Count >= MaxEntries) { row.Fail("EntryLimit","More than 4096 entries."); return; }
            var path = entry.Key?.Replace('\\','/') ?? "";
            ImageRow? image = null;
            if (!entry.IsDirectory && Images.Contains(Path.GetExtension(path)))
            {
                image = new ImageRow {
                    ArchiveId = row.ArchiveId, ArchiveRelativePath = row.RelativePath,
                    EntryIndex = entries.Count+1, InternalPath = path, SpinnerRackSupported = IsPage(entry),
                    FileSizeBytes = entry.Size < 0 ? null : entry.Size,
                    CompressedSizeBytes = entry.CompressedSize < 0 ? null : entry.CompressedSize
                };
                result.Files.Add(image);
            }
            entries.Add((entry,image));
            if (entry.IsEncrypted) { row.Fail("Encrypted","Encrypted entry."); return; }
            if (entry.Size > MaxEntryBytes || (declared += Math.Max(0,entry.Size)) > MaxExtractedBytes)
            {
                row.Fail("ExtractionLimit","Declared sizes exceed reader limits.");
                return;
            }
        }

        row.TotalEntryCount = entries.Count;
        // OrderBy is stable when numeric keys compare equal, as in the reader.
        var ordered = result.Files.OrderBy(f => NaturalKey(f.InternalPath),StringComparer.OrdinalIgnoreCase).ToArray();
        result.Files.Clear();
        result.Files.AddRange(ordered);
        var supported = result.Files.Where(f => f.SpinnerRackSupported).ToArray();
        if (supported.Length > 0) supported[0].IsCover = true;
        row.ImageFileCount = result.Files.Count;
        row.SupportedImageCount = supported.Length;
        row.UnsupportedImageCount = result.Files.Count - supported.Length;
        long expanded = 0;
        var buffer = new byte[65536];
        using var bytes = new MemoryStream();

        async Task<bool> Read(Stream stream, ImageRow? file)
        {
            bytes.SetLength(0);
            int size = 0;
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                int count = stream.Read(buffer);
                if (count == 0) break;
                expanded += count;
                size += count;
                if (expanded > MaxExtractedBytes || size > MaxEntryBytes)
                {
                    row.Fail("ExtractionLimit","Expanded data exceeds reader limits.");
                    return false;
                }
                if (file != null) bytes.Write(buffer,0,count);
            }
            if (file != null)
            {
                file.FileSizeBytes = size;
                await images.Inspect(file,bytes.GetBuffer(),size,ct);
            }
            return true;
        }

        if (book.IsSolid)
        {
            // Preserve the decompression dictionary, including non-images.
            using var reader = book.ExtractAllEntries();
            int i = 0;
            var files = entries.Where(e => !e.Entry.IsDirectory).ToArray();
            while (reader.MoveToNextEntry())
            {
                if (reader.Entry.IsDirectory) continue;
                if (i >= files.Length || reader.Entry.Key != files[i].Entry.Key) throw new InvalidDataException();
                using var stream = reader.OpenEntryStream();
                if (!await Read(stream,files[i++].Image)) return;
            }
            if (i != files.Length) throw new InvalidDataException();
        }
        else
        {
            foreach (var file in result.Files)
            {
                try
                {
                    using var stream = entries[file.EntryIndex-1].Entry.OpenEntryStream();
                    if (!await Read(stream,file)) return;
                }
                catch (Exception e) when (ArchiveError(e))
                {
                    file.ErrorCategory = Encrypted(e) ? "Encrypted" : "Extraction";
                    file.ErrorMessage = $"Image extraction failed ({e.GetType().Name}).";
                }
            }
        }

        int? next = 1;
        foreach (var file in supported)
        {
            if (file.LogicalPageCount != null)
            {
                file.FirstLogicalPageNumber = next;
                file.LastLogicalPageNumber = next + file.LogicalPageCount - 1;
            }
            next += file.LogicalPageCount;
        }
        row.LogicalPageCount = next-1;
        row.CorruptImageCount = result.Files.Count(f => f.ErrorCategory == "Decode");
        row.SinglePageFileCount = supported.Count(f => f.PageClassification == "SinglePage");
        row.TwoPagesFileCount = supported.Count(f => f.PageClassification == "TwoPages");
        row.DoublePageSpreadFileCount = supported.Count(f => f.PageClassification == "DoublePageSpread");
        if (result.Files.All(f => f.FileSizeBytes.HasValue))
            row.TotalUncompressedImageBytes = result.Files.Sum(f => f.FileSizeBytes);
        row.SpinnerRackCompatible = supported.Length > 0 && supported.All(f => f.ErrorCategory == null);
        row.AnalysisCompleted = result.Files.All(f => f.ErrorCategory == null);
        if (!row.AnalysisCompleted)
            row.Fail("Image","One or more images failed. See Files.csv.", row.SpinnerRackCompatible);
        else if (supported.Length == 0)
            row.Fail(entries.Count == 0 ? "Empty" : "NoPages","No eligible JPEG entries.");
    }
}
