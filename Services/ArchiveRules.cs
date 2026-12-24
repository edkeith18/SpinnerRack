using SharpCompress.Common;
using System.Text.RegularExpressions;

namespace SpinnerRack.Services;

internal static class ArchiveRules
{
    public const int MaxArchiveBytes = 128 * 1024 * 1024;
    public const int MaxEntries = 4096;
    public const int MaxEntryBytes = 32 * 1024 * 1024;
    public const int MaxExtractedBytes = 256 * 1024 * 1024;

    public static string? Signature(ReadOnlySpan<byte> bytes) =>
        bytes.Length < 4 ? null : bytes.StartsWith("PK"u8) ? "ZIP" :
        bytes.StartsWith("Rar!"u8) ? "RAR" : null;

    public static bool IsPage(IEntry entry)
    {
        if (entry.IsDirectory || entry.Key is null) return false;
        var name = entry.Key.Replace('\\', '/');
        return (name.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase)
                || name.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase))
            && !name.StartsWith("__MACOSX/", StringComparison.Ordinal)
            && !Path.GetFileName(name).StartsWith("._", StringComparison.Ordinal);
    }

    public static string NaturalKey(string path) => Regex.Replace(path, "[0-9]+", match =>
    {
        var digits = match.Value.TrimStart('0');
        return digits.Length.ToString("D10") + digits;
    });
}
