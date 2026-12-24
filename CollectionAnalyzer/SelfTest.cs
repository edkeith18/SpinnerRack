using System.IO.Compression;
using System.Text.Json;
using static System.Buffers.Binary.BinaryPrimitives;
using SpinnerRack.Services;

namespace SpinnerRack.CollectionAnalyzer;

static class SelfTest
{
    static void Check(bool ok, string label)
    {
        if (!ok) throw new Exception("Synthetic check failed: " + label);
        Console.WriteLine("PASS  " + label);
    }

    static byte[] Zip(params (string Name,byte[] Bytes)[] files)
    {
        using var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream,ZipArchiveMode.Create,true))
            foreach (var file in files)
            {
                using var entry = zip.CreateEntry(file.Name).Open();
                entry.Write(file.Bytes);
            }
        return stream.ToArray();
    }

    // Minimal RAR 4 store-mode fixture. No external archiver or sample artwork.
    static byte[] Rar(byte[] image)
    {
        static uint Crc(byte[] data)
        {
            uint crc = uint.MaxValue;
            foreach (var b in data)
            {
                crc ^= b;
                for (int i=0;i<8;i++) crc = (crc>>1) ^ ((crc & 1)==0 ? 0 : 0xedb88320u);
            }
            return ~crc;
        }
        using var s = new MemoryStream();
        using var writer = new BinaryWriter(s);
        writer.Write("Rar!\u001a\u0007\0"u8);
        void Header(byte type, ushort flags, Action<BinaryWriter> fill)
        {
            using var h = new MemoryStream();
            using var w = new BinaryWriter(h);
            w.Write(type); w.Write(flags); w.Write((ushort)0);
            fill(w);
            h.Position=3; w.Write((ushort)(h.Length+2));
            writer.Write((ushort)Crc(h.ToArray()));
            writer.Write(h.ToArray());
        }
        Header(0x73,0,w=>w.Write(new byte[6]));
        Header(0x74,0x8000,w=>{
            w.Write(image.Length); w.Write(image.Length); w.Write((byte)2); w.Write(Crc(image));
            w.Write(0x50210000); w.Write((byte)20); w.Write((byte)0x30);
            w.Write((ushort)5); w.Write(32); w.Write("1.jpg"u8);
        });
        writer.Write(image);
        Header(0x7b,0,_=>{});
        return s.ToArray();
    }

    static async Task Discovery(CancellationToken ct)
    {
        int requests = 0;
        Task<JsonDocument> Fetch(string url, CancellationToken token)
        {
            requests++;
            var json = url switch
            {
                "next" => """{"value":[{"id":"3","name":"3.cbr","size":1}]}""",
                _ when url.Contains("/items/sub/") => """{"value":[{"id":"4","name":"4.cbz","size":1}]}""",
                _ => """
                    {"value":[{"id":"sub","name":"folder","folder":{}},{"id":"skip","name":"a.txt"},
                      {"id":"1","name":"10.CBZ","size":1},{"id":"1","name":"10.CBZ","size":1},
                      {"id":"2","name":"2.CbR","size":1},{"id":"5","name":"5.cbz","size":1}],
                      "@odata.nextLink":"next"}
                    """
            };
            return Task.FromResult(JsonDocument.Parse(json));
        }
        foreach (var limit in new[] { 2, 10, int.MaxValue })
        {
            requests = 0;
            var items = await Drive.DiscoverItems("root",limit,Fetch,(_,_)=>{},ct);
            if (limit == 2)
                Check(requests == 1 && items.Select(i=>i.Id).SequenceEqual(["2","1"]),
                    "limit stops mid-page before next link or queued folder, counting unique archives");
            else
                Check(requests == 3 && items.Count == 5 && items.Last().Path == "folder/4.cbz",
                    limit == 10 ? "fewer archives than limit" : "unrestricted discovery");
        }
    }

    public static async Task Run(CancellationToken ct)
    {
        await Discovery(ct);
        await using var images = await LocalImages.Start();
        var portrait = Convert.FromBase64String(await images.Synthetic("portrait"));
        var split = Convert.FromBase64String(await images.Synthetic("split"));
        var art = Convert.FromBase64String(await images.Synthetic("continuous"));
        var png = Convert.FromBase64String(await images.Synthetic("png"));
        var item = new Item("synthetic","Example, \"α\".CBZ",0,null,"v1");
        Task<Result> Scan(byte[] data, CancellationToken token) =>
            Analysis.Run(item with { Size=data.Length },(_,_)=>Task.FromResult(data),images,()=>{},token);
        var cbz = Zip(("10.jpg",art),("02.JPG",split),("3.jpeg",portrait),("4.jpg",split),
            ("5.png",png),("__MACOSX/ignored.jpg",portrait),("._ignored.jpg",portrait),("other.txt",[0]));
        var result = await Scan(cbz,ct);
        Check(result.Archive is { ArchiveOpened:true, AnalysisCompleted:true, SpinnerRackCompatible:true,
            LogicalPageCount:6, SupportedImageCount:4, UnsupportedImageCount:3 }, "CBZ, filtering, inventory and logical count");
        var pages = result.Files.Where(f=>f.SpinnerRackSupported).ToArray();
        Check(pages[0] is { FileName:"02.JPG", IsCover:true, LogicalPageCount:1 } &&
            pages[1].Orientation=="Portrait" && pages[3].FileName=="10.jpg","natural order, landscape cover and portrait");
        Check(pages[2] is { PageClassification:"TwoPages", FirstLogicalPageNumber:3, LastLogicalPageNumber:4 } &&
            pages[3] is { PageClassification:"DoublePageSpread", FirstLogicalPageNumber:5, LastLogicalPageNumber:6 },
            "production classifier, split and continuous spread");
        Check(result.Files.Single(f=>f.Extension==".png") is { DetectedImageFormat:"PNG",LogicalPageCount:null },"unsupported PNG");
        Check((await Scan(Rar(portrait),ct)).Archive is { DetectedArchiveFormat:"RAR",LogicalPageCount:1 },"synthetic stored RAR");
        Check((await Scan("PKbroken"u8.ToArray(),ct)).Archive.ErrorCategory != null,"corrupt ZIP");
        Check((await Scan("Rar!broken"u8.ToArray(),ct)).Archive.ErrorCategory != null,"corrupt RAR");
        Check((await Scan(Zip(("bad.jpg",[1,2])),ct)).Archive is { CorruptImageCount:1, LogicalPageCount:null },"undecodable JPEG");
        Check((await Scan(Zip(("only.png",png)),ct)).Archive is {ArchiveOpened:true,SpinnerRackCompatible:false,LogicalPageCount:0},"readable but incompatible archive");
        Check((await Scan(Zip(),ct)).Archive is {ArchiveOpened:true,SpinnerRackCompatible:false},"empty ZIP");
        var encrypted = Zip(("1.jpg",portrait));
        encrypted[6] |= 1;
        encrypted[encrypted.AsSpan().LastIndexOf("PK\u0001\u0002"u8)+8] |= 1;
        Check((await Scan(encrypted,ct)).Archive.ErrorCategory=="Encrypted","encrypted entry rejected");
        var declared = Zip(Enumerable.Range(1,9).Select(i => ($"{i}.jpg",new byte[]{0})).ToArray());
        for (int i=0; i<declared.Length-46; i++)
            if (declared.AsSpan(i).StartsWith("PK\u0001\u0002"u8))
                WriteUInt32LittleEndian(declared.AsSpan(i+24),ArchiveRules.MaxEntryBytes);
        Check((await Scan(declared,ct)).Archive.ErrorCategory=="ExtractionLimit","aggregate declared size limit");
        var failed = await Analysis.Run(item,(_,_)=>throw new HttpRequestException("private test text"),images,()=>{},ct);
        Check(failed.Archive is { DownloadSucceeded:false, ArchiveOpened:null, ImageFileCount:null }
            && !failed.Archive.ErrorMessage!.Contains("private"),"sanitized failed download and missing measurements");
        var oversize = await Analysis.Run(item with {Id="too-large",Size=ArchiveRules.MaxArchiveBytes+1},(_,_)=>throw new Exception(),
            images,()=>{},ct);
        Check(oversize.Archive is {ErrorCategory:"ArchiveLimit",DownloadSucceeded:null},"archive size gate");
        var big = Zip(("test.jpg",new byte[ArchiveRules.MaxEntryBytes+1]));
        Check((await Scan(big,ct)).Archive.ErrorCategory=="ExtractionLimit","entry limit before extraction");
        Check(Csv<ImageRow>.Escape("a,\"β\"\nx") == "\"a,\"\"β\"\"\nx\"","CSV escaping");

        var temp = Directory.CreateTempSubdirectory("synthetic-");
        try
        {
            string folder;
            using (var reports = new Reports(temp.FullName,"test",false))
            {
                folder = reports.Folder;
                reports.Write(result,false);
                using var stop = new CancellationTokenSource();
                stop.Cancel();
                try { await Scan(cbz,stop.Token); throw new Exception(); }
                catch (OperationCanceledException) { Check(true,"cancel during archive"); }
            }
            var file = Path.Combine(folder,"Files.csv");
            var expected = File.ReadAllBytes(file);
            Check(expected.AsSpan().StartsWith(new byte[]{239,187,191}) &&
                File.ReadAllText(file).Contains("Example, \"\"α\"\".CBZ"), "UTF-8 BOM and quoted Unicode path");
            File.AppendAllText(file,"partial");
            using (var reports = new Reports(temp.FullName,"test",true))
            {
                var restored = reports.Load(result.Item,false)!;
                reports.Write(restored,true);
                Check(reports.Load(result.Item with {Version="v2"},false)==null,"changed version invalidation");
                reports.Write(oversize,false);
                Check(reports.Load(oversize.Item,true)==null,"retry failed items");
            }
            using (var limited = new Reports(temp.FullName,"test",true))
                limited.Write(limited.Load(result.Item,true)!,true);
            using (var resumed = new Reports(temp.FullName,"test",true))
            {
                Check(resumed.Load(oversize.Item,false) != null && resumed.Load(oversize.Item,true) == null,
                    "limited retry preserves out-of-scope failure checkpoint");
                resumed.Write(resumed.Load(result.Item,false)!,true);
            }
            Check(expected.SequenceEqual(File.ReadAllBytes(file)), "resume restores exact CSV without duplicates");
        }
        finally { temp.Delete(true); }
    }
}
