// Memi's look: the round "M" badge (application icon, tray icon with a status dot) and small status dots.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static class Art
{
    public static readonly Color Brand = Color.FromArgb(0x4B, 0x57, 0xD6);
    public static readonly Color Green = Color.FromArgb(0x22, 0xA5, 0x5B);
    public static readonly Color Amber = Color.FromArgb(0xE8, 0x9A, 0x1E);
    public static readonly Color Gray = Color.FromArgb(0x8A, 0x90, 0x99);

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    // Round badge with a white "M"; the tray version carries a status dot.
    public static Bitmap Draw(int size, Color? dot)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);
            float pad = size / 16f;
            using (var b = new SolidBrush(Brand)) g.FillEllipse(b, pad, pad, size - 2 * pad, size - 2 * pad);
            using (var family = new FontFamily("Segoe UI"))
            using (var path = new GraphicsPath())
            {
                path.AddString("M", family, (int)FontStyle.Bold, size * 0.62f, new PointF(0, 0), StringFormat.GenericTypographic);
                RectangleF r = path.GetBounds();
                using (var m = new Matrix())
                {
                    m.Translate(size / 2f - (r.X + r.Width / 2f), size / 2f - (r.Y + r.Height / 2f));
                    path.Transform(m);
                }
                g.FillPath(Brushes.White, path);
            }
            if (dot.HasValue)
            {
                float d = size * 0.46f, x = size - d;
                using (var ring = new SolidBrush(Color.White)) g.FillEllipse(ring, x - size / 16f, x - size / 16f, d + size / 16f, d + size / 16f);
                using (var b = new SolidBrush(dot.Value)) g.FillEllipse(b, x, x, d - size / 32f, d - size / 32f);
            }
        }
        return bmp;
    }

    public static Bitmap Dot(Color color, int size)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            using (var b = new SolidBrush(color)) g.FillEllipse(b, 0.5f, 0.5f, size - 1.5f, size - 1.5f);
        }
        return bmp;
    }

    public static Icon TrayIcon(Color dot)
    {
        int size = SystemInformation.SmallIconSize.Width;
        using (var bmp = Draw(size, dot)) return Icon.FromHandle(bmp.GetHicon());
    }

    // The icon embedded in the exe (all sizes), else a drawn one.
    public static Icon AppIcon()
    {
        try
        {
            Icon i = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (i != null) return i;
        }
        catch { }
        using (var bmp = Draw(32, null)) return Icon.FromHandle(bmp.GetHicon());
    }

    public static void Destroy(Icon icon)
    {
        IntPtr h = icon.Handle;
        icon.Dispose();
        DestroyIcon(h);
    }

    // Multi-size .ico with PNG-compressed images (Windows Vista and later).
    public static void WriteIco(string file)
    {
        int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 256 };
        var images = new byte[sizes.Length][];
        for (int i = 0; i < sizes.Length; i++)
            using (var bmp = Draw(sizes[i], null))
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Png);
                images[i] = ms.ToArray();
            }
        using (var w = new BinaryWriter(File.Create(file)))
        {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                byte dim = (byte)(sizes[i] >= 256 ? 0 : sizes[i]);
                w.Write(dim); w.Write(dim); w.Write((byte)0); w.Write((byte)0);
                w.Write((short)1); w.Write((short)32);
                w.Write(images[i].Length); w.Write(offset);
                offset += images[i].Length;
            }
            foreach (var img in images) w.Write(img);
        }
    }
}
