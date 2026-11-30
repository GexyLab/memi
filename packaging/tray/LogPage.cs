// The Log tab: the service's log files (%ProgramData%\Memi\logs, written by WinSW), read-only, newest lines at the
// bottom. Only the end of a large file is shown; "Follow" re-reads the file while the tab is on screen.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

sealed class LogPage : UserControl
{
    const int TailBytes = 512 * 1024;
    static readonly string[] Kinds = { "out", "err", "wrapper" }; // order in the list

    readonly ComboBox file;
    readonly CheckBox follow = new CheckBox { AutoSize = true, Checked = true, Margin = new Padding(Ui.Px(12), 6, 3, 3) };
    readonly Button notepad;
    readonly Label info = Ui.Note("");
    readonly TextBox text = new TextBox
    {
        Multiline = true, ReadOnly = true, WordWrap = false, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill,
        BackColor = SystemColors.Window, Font = new Font("Consolas", 9.5f), HideSelection = false
    };
    readonly Timer timer = new Timer { Interval = 2000 };
    string shownPath = "";
    long shownLength = -1;
    DateTime shownTime;

    public LogPage()
    {
        file = Ui.Combo(false);
        file.Width = Ui.Px(380);
        follow.Text = L.T("log.follow");
        notepad = Ui.Button(L.T("log.notepad"), delegate { if (shownPath != "") Actions.OpenInNotepad(shownPath); });

        var bar = Ui.Row();
        bar.Controls.Add(Ui.Label(L.T("log.file")));
        bar.Controls.Add(file);
        bar.Controls.Add(Ui.Button(L.T("refresh"), delegate { Reload(); }));
        bar.Controls.Add(follow);
        var right = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft, WrapContents = false, Margin = new Padding(0) };
        right.Controls.Add(Ui.Button(L.T("log.folder"), delegate { Actions.Reveal(Directory.Exists(Paths.Logs) ? Paths.Logs : Paths.Data); }));
        right.Controls.Add(notepad);
        var top = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, Margin = new Padding(0) };
        top.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        top.Controls.Add(bar, 0, 0);
        top.Controls.Add(right, 1, 0);
        top.Controls.Add(info, 0, 1);
        top.SetColumnSpan(info, 2);

        Controls.Add(text);
        Controls.Add(top);

        file.SelectedIndexChanged += delegate { ShowFile(true); };
        follow.CheckedChanged += delegate { if (follow.Checked) ShowFile(false); };
        timer.Tick += delegate { if (follow.Checked && Visible) ShowFile(false); };
        timer.Start();
        Disposed += delegate { timer.Dispose(); };
    }

    sealed class LogFile
    {
        public string Path, Name, Kind;
        public override string ToString()
        {
            return (Kind != "" ? L.T("log.kind." + Kind) + "  —  " : "") + Name;
        }
    }

    static string KindOf(string name)
    {
        foreach (string k in Kinds) if (Regex.IsMatch(name, @"\." + k + @"(\.\d+)?\.log$|\." + k + @"\.log(\.\d+)?$", RegexOptions.IgnoreCase)) return k;
        return "";
    }

    static int Rank(LogFile f)
    {
        int k = Array.IndexOf(Kinds, f.Kind);
        return k < 0 ? Kinds.Length : k;
    }

    // Lists the log files again (keeping the chosen one) and shows it.
    public void Reload()
    {
        string keep = file.SelectedItem is LogFile ? ((LogFile)file.SelectedItem).Path : "";
        var list = new List<LogFile>();
        try
        {
            if (Directory.Exists(Paths.Logs))
                foreach (string p in Directory.GetFiles(Paths.Logs, "*.log*"))
                {
                    string n = System.IO.Path.GetFileName(p);
                    list.Add(new LogFile { Path = p, Name = n, Kind = KindOf(n) });
                }
        }
        catch (Exception e) { info.Text = L.F("log.readFailed", Paths.Logs, e.Message); }
        // Current files first (out, err, wrapper), then the rolled-over ones.
        list.Sort(delegate(LogFile a, LogFile b)
        {
            int c = Rank(a).CompareTo(Rank(b));
            if (c != 0) return c;
            c = a.Name.Length.CompareTo(b.Name.Length);
            return c != 0 ? c : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
        });

        file.BeginUpdate();
        file.Items.Clear();
        foreach (LogFile f in list) file.Items.Add(f);
        file.EndUpdate();
        int pick = list.FindIndex(delegate(LogFile f) { return string.Equals(f.Path, keep, StringComparison.OrdinalIgnoreCase); });
        if (pick < 0) pick = list.Count > 0 ? 0 : -1;
        shownLength = -1; // read again even if the file looks unchanged
        if (pick >= 0 && file.SelectedIndex != pick) file.SelectedIndex = pick; // shows it
        else ShowFile(true);
    }

    // Reads the chosen file. Unless `force`, only when it changed since the last read.
    void ShowFile(bool force)
    {
        var f = file.SelectedItem as LogFile;
        notepad.Enabled = f != null;
        if (f == null)
        {
            shownPath = "";
            text.Text = "";
            info.Text = L.F("log.none", Paths.Logs);
            return;
        }
        var fi = new FileInfo(f.Path);
        try { fi.Refresh(); } catch { }
        if (!fi.Exists)
        {
            shownPath = "";
            text.Text = "";
            info.Text = L.F("log.gone", f.Name);
            return;
        }
        if (!force && f.Path == shownPath && fi.Length == shownLength && fi.LastWriteTimeUtc == shownTime) return;

        bool atEnd = f.Path != shownPath || force || AtEnd();
        string body;
        long length;
        bool cut;
        try { body = Tail(f.Path, out length, out cut); }
        catch (Exception e)
        {
            info.Text = L.F("log.readFailed", f.Name, e.Message);
            return;
        }
        shownPath = f.Path;
        shownLength = fi.Length;
        shownTime = fi.LastWriteTimeUtc;

        string when = fi.LastWriteTime.ToString("g", L.Culture);
        info.Text = L.F("log.info", Human(length), when) + (cut ? "  ·  " + L.F("log.tail", Human(TailBytes)) : "");
        if (body.Length == 0) body = L.T("log.empty");

        int keepStart = text.SelectionStart, keepLength = text.SelectionLength;
        int firstLine = First();
        text.Text = body;
        if (atEnd)
        {
            text.SelectionStart = text.TextLength;
            text.SelectionLength = 0;
            text.ScrollToCaret();
        }
        else
        {
            // Someone is reading further up: stay there.
            text.SelectionStart = Math.Min(keepStart, text.TextLength);
            text.SelectionLength = Math.Min(keepLength, text.TextLength - text.SelectionStart);
            ScrollTo(firstLine);
        }
    }

    // The end of the file as text. WinSW keeps the file open, so it is read with sharing.
    static string Tail(string path, out long length, out bool cut)
    {
        using (var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            length = s.Length;
            cut = length > TailBytes;
            if (cut) s.Seek(-TailBytes, SeekOrigin.End);
            var buf = new byte[(int)Math.Min(length, TailBytes)];
            int got = 0, n;
            while (got < buf.Length && (n = s.Read(buf, got, buf.Length - got)) > 0) got += n;
            int start = 0;
            if (cut) // from the first whole line
            {
                int nl = Array.IndexOf(buf, (byte)'\n', 0, got);
                if (nl >= 0) start = nl + 1;
            }
            else if (got >= 3 && buf[0] == 0xEF && buf[1] == 0xBB && buf[2] == 0xBF) start = 3;
            string t = Encoding.UTF8.GetString(buf, start, got - start);
            return Regex.Replace(t, "\r?\n", "\r\n").TrimEnd('\r', '\n');
        }
    }

    static string Human(long bytes)
    {
        if (bytes < 1024) return bytes.ToString(L.Culture) + " B";
        if (bytes < 1048576) return (bytes / 1024.0).ToString("0.#", L.Culture) + " KB";
        return (bytes / 1048576.0).ToString("0.#", L.Culture) + " MB";
    }

    // ---- scroll position (Win32 edit control) ------------------------------------------------------------
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    const int EM_GETFIRSTVISIBLELINE = 0xCE, EM_LINESCROLL = 0xB6, EM_GETLINECOUNT = 0xBA;

    int First()
    {
        return text.IsHandleCreated ? (int)SendMessage(text.Handle, EM_GETFIRSTVISIBLELINE, IntPtr.Zero, IntPtr.Zero) : 0;
    }

    void ScrollTo(int line)
    {
        if (!text.IsHandleCreated) return;
        SendMessage(text.Handle, EM_LINESCROLL, IntPtr.Zero, (IntPtr)(line - First()));
    }

    // True when the last line is on screen (or there is nothing to scroll).
    bool AtEnd()
    {
        if (!text.IsHandleCreated || text.TextLength == 0) return true;
        int lines = (int)SendMessage(text.Handle, EM_GETLINECOUNT, IntPtr.Zero, IntPtr.Zero);
        int visible = Math.Max(1, text.ClientSize.Height / Math.Max(1, text.Font.Height));
        return First() + visible >= lines - 1;
    }
}
