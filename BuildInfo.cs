using System.Globalization;
using System.Reflection;

namespace SpinnerRack;

internal static class BuildInfo
{
    private static readonly AssemblyMetadataAttribute[] Metadata =
        typeof(BuildInfo).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().ToArray();

    private static string Read(string key) => Metadata.Single(item => item.Key == key).Value ?? "";

    public static string Commit { get; } = Read("Commit");
    public static string PacificTime { get; } = FormatTime();

    private static string FormatTime()
    {
        var utc = DateTimeOffset.Parse(Read("BuildUtc"), CultureInfo.InvariantCulture);
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/Los_Angeles");
        var local = TimeZoneInfo.ConvertTime(utc, zone);
        var abbreviation = zone.IsDaylightSavingTime(local) ? "PDT" : "PST";
        return local.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture) + " " + abbreviation;
    }
}
