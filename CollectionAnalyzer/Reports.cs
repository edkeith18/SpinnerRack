using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace SpinnerRack.CollectionAnalyzer;

record Item(string Id, string Path, long Size, DateTimeOffset? Modified, string? Version);

sealed class ArchiveRow
{
    public required string ArchiveId { get; init; }
    public required string RelativePath { get; init; }
    public string ArchiveName => Path.GetFileName(RelativePath);
    public string Extension => Path.GetExtension(ArchiveName).ToLowerInvariant();
    public string? DetectedArchiveFormat { get; set; }
    public long ArchiveSizeBytes { get; init; }
    public decimal ArchiveSizeKB => ArchiveSizeBytes / 1024m;
    public DateTimeOffset? LastModifiedUtc { get; init; }
    public bool? DownloadSucceeded { get; set; }
    public bool? ArchiveOpened { get; set; }
    public bool AnalysisCompleted { get; set; }
    public bool? SpinnerRackCompatible { get; set; }
    public int? TotalEntryCount { get; set; }
    public int? ImageFileCount { get; set; }
    public int? SupportedImageCount { get; set; }
    public int? UnsupportedImageCount { get; set; }
    public int? SinglePageFileCount { get; set; }
    public int? TwoPagesFileCount { get; set; }
    public int? DoublePageSpreadFileCount { get; set; }
    public int? LogicalPageCount { get; set; }
    public int? CorruptImageCount { get; set; }
    public long? TotalUncompressedImageBytes { get; set; }
    public string? ArchiveSHA256 { get; set; }
    public long? DownloadMilliseconds { get; set; }
    public long? AnalysisMilliseconds { get; set; }
    public string? ErrorCategory { get; set; }
    public string? ErrorMessage { get; set; }

    public void Fail(string category, string message, bool? compatible = false)
    {
        ErrorCategory = category;
        ErrorMessage = message;
        SpinnerRackCompatible = compatible;
    }
}

sealed class ImageRow
{
    public required string ArchiveId { get; init; }
    public required string ArchiveRelativePath { get; init; }
    public string ArchiveName => Path.GetFileName(ArchiveRelativePath);
    public int EntryIndex { get; init; }
    public string FileName => Path.GetFileName(InternalPath);
    public required string InternalPath { get; init; }
    public string Extension => Path.GetExtension(FileName).ToLowerInvariant();
    public string? DetectedImageFormat { get; set; }
    public long? FileSizeBytes { get; set; }
    public long? CompressedSizeBytes { get; init; }
    public int? WidthPixels { get; set; }
    public int? HeightPixels { get; set; }
    public double? Megapixels => WidthPixels * (double?)HeightPixels / 1e6;
    public double? AspectRatio => (double?)WidthPixels / HeightPixels;
    public double? HorizontalDPI { get; set; }
    public double? VerticalDPI { get; set; }
    public string? ColorMode { get; set; }
    public int? BitsPerPixel { get; set; }
    public string? Orientation => WidthPixels == null ? null :
        WidthPixels == HeightPixels ? "Square" : WidthPixels > HeightPixels ? "Landscape" : "Portrait";
    public bool IsCover { get; set; }
    public bool SpinnerRackSupported { get; init; }
    public bool? ImageDecodeSucceeded { get; set; }
    public string? PageClassification { get; set; }
    public double? SeamScore { get; set; }
    public string? ClassificationReason { get; set; }
    public int? LogicalPageCount { get; set; }
    public int? FirstLogicalPageNumber { get; set; }
    public int? LastLogicalPageNumber { get; set; }
    public string? ErrorCategory { get; set; }
    public string? ErrorMessage { get; set; }
}

record Result(Item Item, ArchiveRow Archive, List<ImageRow> Files)
{
    public static Result Create(Item item) => new(item, new ArchiveRow {
        ArchiveId = item.Id, RelativePath = item.Path, ArchiveSizeBytes = item.Size,
        LastModifiedUtc = item.Modified?.ToUniversalTime()
    }, []);
}

sealed class Csv<T>(string path) : IDisposable
{
    static readonly System.Reflection.PropertyInfo[] Columns = typeof(T).GetProperties();
    readonly StreamWriter writer = new(path, false, new UTF8Encoding(true)) { NewLine = "\r\n" };
    public void Header() => writer.WriteLine(string.Join(',', Columns.Select(p => p.Name)));
    public void Append(T row) => writer.WriteLine(string.Join(',', Columns.Select(p => Escape(p.GetValue(row)))));
    public void Flush() => writer.Flush();
    public void Dispose() => writer.Dispose();

    internal static string Escape(object? value)
    {
        var s = value switch {
            DateTimeOffset date => date.UtcDateTime.ToString("O", CultureInfo.InvariantCulture),
            _ => Convert.ToString(value, CultureInfo.InvariantCulture) ?? ""
        };
        return s.IndexOfAny([',','"', '\r','\n']) < 0 ? s : "\"" + s.Replace("\"", "\"\"") + "\"";
    }
}

// Atomic per-item records are authoritative. CSVs are projections rebuilt on
// resume, so a crash between either CSV write and its flush is recoverable.
sealed class Reports : IDisposable
{
    readonly FileStream runLock;
    readonly Csv<ArchiveRow> archives;
    readonly Csv<ImageRow> files;
    readonly string state;
    public string Folder { get; }
    static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    public Reports(string output, string scope, bool resume)
    {
        var parent = Path.Combine(output, Hash(scope)[..16]);
        Directory.CreateDirectory(parent);
        Folder = resume ? Directory.EnumerateDirectories(parent, "run-*").OrderDescending(StringComparer.Ordinal)
            .FirstOrDefault(d => File.Exists(Path.Combine(d, ".collection-analyzer", "v1")))
            ?? throw new NoCheckpointException() :
            Path.Combine(parent, $"run-{DateTime.UtcNow:yyyyMMdd-HHmmss-fffffff}-{Guid.NewGuid():N}");
        state = Path.Combine(Folder, ".collection-analyzer");
        Directory.CreateDirectory(state);
        runLock = File.Open(Path.Combine(state, "v1"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try {
            archives = new(Path.Combine(Folder, "Archives.csv"));
            files = new(Path.Combine(Folder, "Files.csv"));
            archives.Header();
            files.Header();
        } catch {
            archives?.Dispose();
            files?.Dispose();
            runLock.Dispose();
            throw;
        }
    }

    string Record(Item item) => Path.Combine(state, Hash(item.Id) + ".json");
    public Result? Load(Item item, bool retry)
    {
        var path = Record(item);
        if (!File.Exists(path) || string.IsNullOrEmpty(item.Version)) return null;
        using var input = File.OpenRead(path);
        var saved = JsonSerializer.Deserialize<Result>(input);
        if (saved == null || saved.Item != item || retry && saved.Archive.ErrorCategory != null) return null;
        return saved;
    }

    public void Write(Result result, bool cached)
    {
        if (!cached)
        {
            var path = Record(result.Item);
            using (var stream = File.Create(path + ".tmp"))
            {
                JsonSerializer.Serialize(stream, result);
                stream.Flush(true);
            }
            File.Move(path + ".tmp", path, true);
        }
        foreach (var file in result.Files) files.Append(file);
        archives.Append(result.Archive);
        files.Flush();
        archives.Flush();
    }

    public void Dispose()
    {
        try { files.Dispose(); }
        finally { try { archives.Dispose(); } finally { runLock.Dispose(); } }
    }
}

sealed class NoCheckpointException : Exception;
