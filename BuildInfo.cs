using System.Globalization;
using System.Reflection;

namespace SpinnerRack;

internal static class BuildInfo
{
    public static string PacificTime { get; } = FormatTime();

    private static string FormatTime()
    {
        var timestamp = typeof(BuildInfo).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
            .Single(item => item.Key == "BuildUtc").Value!;
        var utc = DateTimeOffset.Parse(timestamp, CultureInfo.InvariantCulture);
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/Los_Angeles");
        var local = TimeZoneInfo.ConvertTime(utc, zone);
        var abbreviation = zone.IsDaylightSavingTime(local) ? "PDT" : "PST";
        return local.ToString("yyyy-MM-dd h:mm tt", CultureInfo.InvariantCulture) + " " + abbreviation;
    }
}
