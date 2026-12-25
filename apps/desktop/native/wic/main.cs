// ck-wic: still images through the Windows Imaging Component (WIC), for formats sharp can't read (HEIC/HEIF, BMP, ICO…).
// The codecs are Windows' own: HEIC needs the "HEIF Image Extensions" and "HEVC Video Extensions" from the Store
// (ADR-009: CK ships no HEVC code). Same protocol as ck-imageio: one JSON request per stdin line, one JSON answer per
// stdout line. Compiled by scripts/build-wic.mjs with the C# 5 compiler that is part of Windows.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Versioning;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;

// Without it .NET applies its oldest path rules (no paths over 260 characters).
[assembly: TargetFramework(".NETFramework,Version=v4.8")]

class HelperError : Exception
{
    public readonly string Code;
    public HelperError(string code, string message) : base(message) { Code = code; }
}

static class Program
{
    const int MaxEdge = 16384;
    const long MaxPixels = 600000000;

    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static readonly Stream Out = Console.OpenStandardOutput();
    // WPF objects belong to the thread that made them, so the workers live as long as the process.
    static readonly BlockingCollection<Dictionary<string, object>> Queue = new BlockingCollection<Dictionary<string, object>>();

    static void Main()
    {
        for (int i = 0; i < Math.Max(2, Environment.ProcessorCount / 2); i++)
        {
            var t = new Thread(Work);
            t.IsBackground = true;
            t.Start();
        }
        using (var input = new StreamReader(Console.OpenStandardInput(), Utf8))
        {
            string line;
            while ((line = input.ReadLine()) != null)
            {
                Dictionary<string, object> req = null;
                try { req = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line); }
                catch (Exception) { /* answered as malformed below */ }
                if (req == null || !req.ContainsKey("id") || !req.ContainsKey("op")) Fail(-1, "invalid", "malformed request");
                else Queue.Add(req);
            }
        }
    }

    static void Work()
    {
        foreach (var req in Queue.GetConsumingEnumerable())
        {
            int id = Convert.ToInt32(req["id"]);
            try
            {
                object args;
                req.TryGetValue("args", out args);
                var a = args as Dictionary<string, object> ?? new Dictionary<string, object>();
                object result;
                switch ((string)req["op"])
                {
                    case "ping": result = new Dictionary<string, object> { { "version", 1 }, { "os", Environment.OSVersion.VersionString } }; break;
                    case "render": result = Render(a); break;
                    default: throw new HelperError("invalid", "unknown op");
                }
                Send(new Dictionary<string, object> { { "id", id }, { "ok", true }, { "result", result } });
            }
            catch (HelperError e) { Fail(id, e.Code, e.Message); }
            catch (Exception e) { Fail(id, "failed", e.GetType().Name + ": " + e.Message); }
            // Decoded pixels are native memory that .NET only frees with the objects holding them.
            GC.Collect();
            GC.WaitForPendingFinalizers();
        }
    }

    static void Fail(int id, string code, string message)
    {
        Send(new Dictionary<string, object> { { "id", id }, { "ok", false }, { "code", code }, { "error", message } });
    }

    static void Send(object message)
    {
        byte[] b = Utf8.GetBytes(new JavaScriptSerializer().Serialize(message) + "\n");
        lock (Out)
        {
            Out.Write(b, 0, b.Length);
            Out.Flush();
        }
    }

    // ISO base media file whose brand is a HEIF one: when WIC can't open it, the codec is what is missing.
    static bool IsHeif(Stream s)
    {
        var b = new byte[12];
        int n = s.Read(b, 0, 12);
        s.Position = 0;
        if (n < 12 || Encoding.ASCII.GetString(b, 4, 4) != "ftyp") return false;
        string brand = Encoding.ASCII.GetString(b, 8, 4);
        return brand == "mif1" || brand == "msf1" || brand.StartsWith("he") || brand == "avci";
    }

    static bool CodecMissing(Exception e)
    {
        for (; e != null; e = e.InnerException)
        {
            uint hr = (uint)e.HResult;
            // WINCODEC_ERR_COMPONENTNOTFOUND, MF_E_TOPO_CODEC_NOT_FOUND, MF_E_INVALIDMEDIATYPE
            if (hr == 0x88982F50 || hr == 0xC00D5212 || hr == 0xC00D36B4 || e is NotSupportedException) return true;
        }
        return false;
    }

    static object Render(Dictionary<string, object> a)
    {
        string path = (string)a["path"], dest = (string)a["out"];
        object max;
        a.TryGetValue("maxPixel", out max);
        int edge = max == null ? MaxEdge : Math.Min(MaxEdge, Math.Max(1, Convert.ToInt32(max)));
        if (!File.Exists(path)) throw new HelperError("notfound", "file not readable");
        using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            bool heif = IsHeif(file);
            try { return Decode(file, dest, edge, max == null); }
            catch (HelperError) { throw; }
            catch (IOException) { throw; }
            catch (Exception e)
            {
                if (heif && CodecMissing(e)) throw new HelperError("nocodec", "Windows has no codec for this file");
                throw new HelperError("unsupported", "WIC: " + e.Message);
            }
        }
    }

    static object Decode(Stream file, string dest, int edge, bool full)
    {
        var decoder = BitmapDecoder.Create(file, BitmapCreateOptions.PreservePixelFormat | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None);
        BitmapFrame frame = decoder.Frames[0];
        // An icon holds the same picture in several sizes.
        if (decoder is IconBitmapDecoder)
            foreach (var f in decoder.Frames) if (f.PixelWidth > frame.PixelWidth) frame = f;
        int w = frame.PixelWidth, h = frame.PixelHeight;
        if ((long)w * h > MaxPixels) throw new HelperError("unsupported", "image too large");

        // HEIF: the codec has already applied the file's rotation and mirroring; its EXIF orientation only repeats them.
        BitmapSource img = frame;
        bool alpha = HasAlpha(frame.Format);
        img = new FormatConvertedBitmap(img, alpha ? PixelFormats.Pbgra32 : PixelFormats.Bgr32, null, 0);
        double scale = (double)edge / Math.Max(w, h);
        if (scale < 1) img = new TransformedBitmap(img, new ScaleTransform(Math.Max(scale, 1.0 / w), Math.Max(scale, 1.0 / h)));
        if (alpha) img = new FormatConvertedBitmap(img, PixelFormats.Bgra32, null, 0);
        img = ToSrgb(img, frame, alpha);

        int ow = img.PixelWidth, oh = img.PixelHeight, stride = ow * 4;
        // The HEIF codec is over twice as fast when read in strips, and only then do several photos decode in parallel.
        const int Rows = 256;
        var src = new byte[stride * Math.Min(Rows, oh)];
        var rgb = new byte[ow * 3 * Math.Min(Rows, oh)];
        long bytes = 0;
        using (var o = new FileStream(dest, FileMode.Create, FileAccess.Write))
        {
            for (int y = 0; y < oh; y += Rows)
            {
                int n = Math.Min(Rows, oh - y), len = ow * n * 3;
                img.CopyPixels(new Int32Rect(0, y, ow, n), src, stride, 0);
                for (int i = 0, j = 0; j < len; i += 4, j += 3)
                {
                    if (alpha && src[i + 3] != 255)
                    {
                        // No alpha in thumbnails and analysis: flattened over white, as on macOS.
                        int al = src[i + 3], white = 255 * (255 - al);
                        rgb[j] = (byte)((src[i + 2] * al + white) / 255);
                        rgb[j + 1] = (byte)((src[i + 1] * al + white) / 255);
                        rgb[j + 2] = (byte)((src[i] * al + white) / 255);
                        continue;
                    }
                    rgb[j] = src[i + 2];
                    rgb[j + 1] = src[i + 1];
                    rgb[j + 2] = src[i];
                }
                o.Write(rgb, 0, len);
                bytes += len;
            }
        }
        return new Dictionary<string, object>
        {
            { "width", w }, { "height", h }, { "outWidth", ow }, { "outHeight", oh }, { "bytes", bytes },
            { "frameCount", decoder is IconBitmapDecoder ? 1 : decoder.Frames.Count }, { "capped", full && Math.Max(w, h) > MaxEdge }
        };
    }

    static bool HasAlpha(PixelFormat f)
    {
        return f == PixelFormats.Bgra32 || f == PixelFormats.Pbgra32 || f == PixelFormats.Rgba64 || f == PixelFormats.Prgba64
            || f == PixelFormats.Rgba128Float || f == PixelFormats.Prgba128Float;
    }

    // iPhone photos are Display P3; everything downstream expects sRGB.
    static BitmapSource ToSrgb(BitmapSource img, BitmapFrame frame, bool alpha)
    {
        try
        {
            var contexts = frame.ColorContexts;
            if (contexts == null || contexts.Count == 0) return img;
            var srgb = new ColorContext(PixelFormats.Bgra32);
            if (contexts[0] == srgb) return img;
            var c = new ColorConvertedBitmap(img, contexts[0], srgb, alpha ? PixelFormats.Bgra32 : PixelFormats.Bgr32);
            c.CopyPixels(new Int32Rect(0, 0, 1, 1), new byte[4], 4, 0);
            return c;
        }
        catch (Exception)
        {
            return img; // unusable profile: the plain pixels are still a good picture
        }
    }
}
