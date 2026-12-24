using System.Diagnostics;

namespace SpinnerRack.CollectionAnalyzer;

sealed class Dashboard : IDisposable
{
    readonly Stopwatch elapsed = Stopwatch.StartNew();
    readonly Stopwatch processing = new();
    readonly Timer? timer;
    readonly object gate = new();
    string operation = "Discovering", path = "";
    int folders, total, ok, failed, processed;
    long images, pages, bytes;
    bool disposed;

    public Dashboard()
    {
        if (Console.IsOutputRedirected || Environment.GetEnvironmentVariable("TERM") == "dumb")
            Console.WriteLine("Discovering archives...");
        else
        {
            Console.Write("\x1b[?1049h\x1b[?25l");
            timer = new Timer(_ => Render(),null,0,500);
        }
    }

    public void Discover(int visited,int count) { lock (gate) { folders=visited; total=count; } }
    public void Begin(int count)
    {
        lock (gate) { total=count; operation="Restoring checkpoint"; }
        if (timer == null) Console.WriteLine($"Selected {count:N0} archives.");
    }
    public void Set(string stage, string name)
    {
        lock (gate) { operation=stage; path=name; processing.Start(); }
    }
    public void Add(ArchiveRow row, bool cached)
    {
        lock (gate)
        {
            if (row.ErrorCategory == null) ok++; else failed++;
            images += row.ImageFileCount ?? 0;
            pages += row.LogicalPageCount ?? 0;
            if (row.DownloadSucceeded == true) bytes += row.ArchiveSizeBytes;
            if (!cached) processed++;
            if (timer == null && (ok+failed)%100 == 0) Console.WriteLine($"{ok+failed:N0}/{total:N0} processed, {failed:N0} failed.");
        }
    }

    static string Duration(TimeSpan t) => $"{(int)t.TotalHours:00}:{t.Minutes:00}:{t.Seconds:00}";
    string Counts => $"Archives  {ok:N0} successful   {failed:N0} failed";
    string Totals => $"Images  {images:N0}    Pages  {pages:N0}    Downloaded  {bytes/1e9:N2} GB";

    void Render()
    {
        lock (gate)
        {
            if (disposed) return;
            try
            {
                int width = Math.Clamp(Console.WindowWidth-2, 1, 92);
                int done = ok + failed;
                double fraction = total == 0 ? 0 : (double)done / total;
                int bars = Math.Clamp(width-12,1,50);
                int filled = (int)(fraction*bars);
                string eta = "--:--:--", finish = "--:--";
                if (processed >= 3)
                {
                    var remaining = processing.Elapsed * ((double)(total-done)/processed);
                    eta = Duration(remaining);
                    finish = DateTime.Now.Add(remaining).ToString("t");
                }
                string[] lines = [
                    "SpinnerRack  /  Collection Analyzer", new string('─',width),
                    operation == "Discovering" ? $"Discovering   {folders:N0} folders   {total:N0} archives" :
                        $"{operation} {Math.Min(total,done+1):N0} of {total:N0}",
                    path, $"[{new string('█',filled)}{new string('─',bars-filled)}]  {fraction:P1}",
                    "", Counts, Totals, $"Elapsed  {Duration(elapsed.Elapsed)}   Remaining  {eta}   Finish  {finish}",
                    new string('─',width), "Ctrl+C to pause • --resume to continue"
                ];
                var output = new System.Text.StringBuilder("\x1b[H");
                foreach (var line in lines.Take(Math.Max(0,Console.WindowHeight-1)))
                {
                    // Archive names are untrusted terminal input.
                    var clean = new string(line.Select(c => char.IsControl(c) ? ' ' : c).ToArray());
                    if (clean.Length > width) clean = "…" + clean[^(width-1)..];
                    output.Append("\x1b[2K").Append(clean).Append("\r\n");
                }
                Console.Write(output.Append("\x1b[J"));
            }
            catch (IOException) { }
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            disposed=true;
            timer?.Dispose();
            if (timer != null) Console.Write("\x1b[?25h\x1b[?1049l");
            Console.WriteLine($"{Counts}   {ok+failed:N0} of {total:N0}\n{Totals}\nElapsed  {Duration(elapsed.Elapsed)}");
        }
    }
}
