using static System.Buffers.Binary.BinaryPrimitives;

namespace SpinnerRack.CollectionAnalyzer;

static class Metadata
{
    // Read encoded properties, never Chromium's display density or decoded RGBA depth.
    public static void Read(ReadOnlySpan<byte> data, ImageRow row)
    {
        if (data.StartsWith(new byte[]{255,216}))
        {
            row.DetectedImageFormat = "JPEG";
            int p = 2;
            while (p+4 <= data.Length && data[p++] == 255)
            {
                while (p<data.Length && data[p]==255) p++;
                if (p+3>data.Length) break;
                var marker = data[p++];
                var size = ReadUInt16BigEndian(data[p..]);
                if (size < 2 || p+size > data.Length || marker == 218) break;
                var block = data.Slice(p+2,size-2);
                if (marker == 224 && block.Length >= 12 && block.StartsWith("JFIF\0"u8))
                    Density(row, block[7], ReadUInt16BigEndian(block[8..]), ReadUInt16BigEndian(block[10..]));
                if (marker == 225 && block.StartsWith("Exif\0\0"u8)) Exif(block[6..],row);
                if (marker is 192 or 193 or 194 && block.Length >= 6)
                {
                    row.BitsPerPixel = block[0]*block[5];
                    row.ColorMode = block[5] switch { 1=>"Grayscale", 3=>"Color (3 components)", 4=>"Color (4 components)", _=>null };
                }
                p += size;
            }
        }
        else if (data.Length >= 33 && data[1..8].SequenceEqual("PNG\r\n\u001a\n"u8))
        {
            row.DetectedImageFormat = "PNG";
            var mode = data[25];
            row.ColorMode = mode switch {0=>"Grayscale",2=>"RGB",3=>"Indexed",4=>"Gray + alpha",6=>"RGBA",_=>null};
            row.BitsPerPixel = data[24] * (mode switch {2=>3,4=>2,6=>4,_=>1});
            while (data.Length >= 24)
            {
                var n = ReadUInt32BigEndian(data[8..]);
                if (n > data.Length-20) break;
                if (data[12..16].SequenceEqual("pHYs"u8) && n==9 && data[24]==1)
                    Density(row,1,ReadUInt32BigEndian(data[16..])*.0254, ReadUInt32BigEndian(data[20..])*.0254);
                data = data[(12+(int)n)..];
            }
        }
        else if (data.StartsWith("GIF8"u8)) row.DetectedImageFormat = "GIF";
        else if (data.StartsWith("BM"u8)) row.DetectedImageFormat = "BMP";
        else if (data.StartsWith("II*\0"u8) || data.StartsWith("MM\0*"u8)) { row.DetectedImageFormat = "TIFF"; Exif(data,row); }
        else if (data.Length >= 12 && data[8..12].SequenceEqual("WEBP"u8)) row.DetectedImageFormat = "WebP";
        else if (data.Length >= 12 && data[4..8].SequenceEqual("ftyp"u8))
            row.DetectedImageFormat = System.Text.Encoding.ASCII.GetString(data[8..12]) switch {
                "avif" or "avis"=>"AVIF", "heic" or "heix" or "mif1"=>"HEIF", _=>null };
    }

    static void Density(ImageRow row, int units, double x, double y)
    {
        if (units is not (1 or 2)) return;
        var scale = units == 2 ? 2.54 : 1;
        if (x>0) row.HorizontalDPI = x*scale;
        if (y>0) row.VerticalDPI = y*scale;
    }

    static void Exif(ReadOnlySpan<byte> t, ImageRow row)
    {
        if (t.Length < 10) return;
        bool little = t.StartsWith("II"u8);
        uint U32(ReadOnlySpan<byte> b) => little ? ReadUInt32LittleEndian(b) : ReadUInt32BigEndian(b);
        ushort U16(ReadOnlySpan<byte> b) => little ? ReadUInt16LittleEndian(b) : ReadUInt16BigEndian(b);
        var start = U32(t[4..]);
        if (start > t.Length-2) return;
        int p = (int)start, count = U16(t[p..]), units = 0;
        double x = 0, y = 0;
        for (p+=2; count-- > 0 && p <= t.Length-12; p+=12)
        {
            int tag = U16(t[p..]);
            if (tag == 296) units = U16(t[(p+8)..]);
            if (tag is not (282 or 283)) continue;
            var offset = U32(t[(p+8)..]);
            if (offset > t.Length-8) continue;
            var value = t[(int)offset..];
            var divisor = U32(value[4..]);
            if (divisor == 0) continue;
            if (tag == 282) x = (double)U32(value)/divisor;
            else y = (double)U32(value)/divisor;
        }
        Density(row,units-1,x,y);
    }
}
