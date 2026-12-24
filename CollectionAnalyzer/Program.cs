using Microsoft.Identity.Client;
using Microsoft.Playwright;
using System.Text;

namespace SpinnerRack.CollectionAnalyzer;

internal static class Program
{
    const string Help = """
        SpinnerRack Collection Analyzer
        dotnet run --project CollectionAnalyzer -- [options]
          --root PATH     Folder relative to OneDrive (or / for drive root)
          --output PATH   Parent directory for separate timestamped runs
          --limit N       Stop discovery after N distinct archives
          --resume        Resume latest run for this account and folder
          --retry-failed  Resume and retry failed items
          --self-test     Offline synthetic tests only
          --help          Show usage
        Set SPINNERRACK_CLIENT_ID and SPINNERRACK_ROOT. Optional SPINNERRACK_OUTPUT
        defaults to ~/SpinnerRackReports. Use --root or --output to override.
        """;

    public static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        using var cancel = new CancellationTokenSource();
        Console.CancelKeyPress += (_,e) => { e.Cancel=true; cancel.Cancel(); };
        var ct = cancel.Token;
        string? folder = null;
        try
        {
            if (args.Contains("--help")) { Console.WriteLine(Help); return 0; }
            if (args is ["--self-test"]) { await SelfTest.Run(ct); return 0; }
            string? root = Environment.GetEnvironmentVariable("SPINNERRACK_ROOT");
            string? output = Environment.GetEnvironmentVariable("SPINNERRACK_OUTPUT");
            int limit = int.MaxValue;
            bool resume = false, retry = false;
            for (int i=0; i<args.Length; i++)
            {
                string Value() => ++i < args.Length && !args[i].StartsWith("--") ? args[i] : throw new ArgumentException();
                switch (args[i])
                {
                    case "--root": root=Value(); break;
                    case "--output": output=Value(); break;
                    case "--limit": if (!int.TryParse(Value(),out limit) || limit < 1) throw new ArgumentException(); break;
                    case "--resume": resume=true; break;
                    case "--retry-failed": retry=resume=true; break;
                    default: throw new ArgumentException();
                }
            }
            if (string.IsNullOrWhiteSpace(root) || root.Split('/').Any(x => x is "." or "..") ||
                !Guid.TryParse(Environment.GetEnvironmentVariable("SPINNERRACK_CLIENT_ID"),out var client))
                throw new ArgumentException();
            if (string.IsNullOrWhiteSpace(output)) output = null;
            output = Path.GetFullPath(output ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),"SpinnerRackReports"));
            await using var images = await LocalImages.Start();
            using var drive = new Drive(client.ToString());
            Console.WriteLine("Sign in with the personal Microsoft account that owns the collection.");
            await drive.SignIn(ct);
            int failures = 0;
            using (var progress = new Dashboard())
            {
                var (scope, items) = await drive.Discover(root,limit,progress.Discover,ct);
                progress.Begin(items.Count);
                using var reports = new Reports(output,scope,resume);
                folder = reports.Folder;
                var pending = new List<Item>();
                foreach (var item in items)
                {
                    ct.ThrowIfCancellationRequested();
                    var cached = resume ? reports.Load(item,retry) : null;
                    if (cached == null) pending.Add(item);
                    else
                    {
                        reports.Write(cached,true);
                        progress.Add(cached.Archive,true);
                        if (cached.Archive.ErrorCategory != null) failures++;
                    }
                }
                foreach (var item in pending)
                {
                    ct.ThrowIfCancellationRequested();
                    progress.Set("Downloading archive",item.Path);
                    var result = await Analysis.Run(item,drive.Download,images,() => progress.Set("Analyzing archive",item.Path),ct);
                    ct.ThrowIfCancellationRequested();
                    reports.Write(result,false);
                    progress.Add(result.Archive,false);
                    if (result.Archive.ErrorCategory != null) failures++;
                }
            }
            Console.WriteLine("Analysis complete.");
            return failures == 0 ? 0 : 1;
        }
        catch (Exception) when (ct.IsCancellationRequested)
        {
            Console.WriteLine("Paused. Run again with --resume.");
            return 130;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error switch {
                ArgumentException => "Check options and environment variables. Use --help.",
                MsalException msal => "Microsoft sign-in failed (" + msal.ErrorCode + "). Verify desktop registration and sign in again.",
                UnauthorizedAccessException => "Access denied. Verify sign-in and output permissions.",
                PlaywrightException => "Local Chromium unavailable. Check the Playwright headless shell installation.",
                HttpRequestException http => $"Graph discovery failed (HTTP {(int?)http.StatusCode}). Check folder and permissions.",
                IOException => "I/O failed. Check output space, permissions, locks and connectivity.",
                NoCheckpointException => "No matching run found. Verify root, account and output directory.",
                _ => $"Analysis stopped ({error.GetType().Name})."
            });
            return 2;
        }
        finally
        {
            if (folder != null)
                Console.WriteLine($"Reports: {Path.Combine(folder,"Archives.csv")}\n         {Path.Combine(folder,"Files.csv")}\nCheckpoint: {Path.Combine(folder,".collection-analyzer")}");
        }
    }
}
