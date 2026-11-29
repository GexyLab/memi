// Small Windows Forms helpers shared by the window's pages: background work, dialogs, layout, DPI.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// A combo box entry: what is shown and the value behind it.
sealed class Item
{
    public readonly string Value, Text;
    public Item(string value, string text) { Value = value; Text = text; }
    public override string ToString() { return Text; }
}

static class Ui
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);
    [DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    static float scale = 0;
    public static int Px(int v)
    {
        if (scale == 0) using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
        return (int)Math.Round(v * scale);
    }

    // Runs `work` on a worker thread, then `done` (or an error box) on the UI thread, then `always`.
    public static void Run<T>(Control owner, Func<T> work, Action<T> done)
    {
        Run(owner, work, done, null);
    }

    public static void Run<T>(Control owner, Func<T> work, Action<T> done, Action always)
    {
        if (!owner.IsHandleCreated) { var h = owner.Handle; }
        Form f = owner.FindForm();
        if (f != null) f.Cursor = Cursors.AppStarting;
        ThreadPool.QueueUserWorkItem(delegate
        {
            T r = default(T);
            Exception err = null;
            try { r = work(); } catch (Exception e) { err = e; }
            if (owner.IsDisposed) return;
            try
            {
                owner.BeginInvoke((MethodInvoker)delegate
                {
                    if (f != null && !f.IsDisposed) f.Cursor = Cursors.Default;
                    try
                    {
                        if (err != null) Error(owner, err.Message);
                        else if (done != null) done(r);
                    }
                    catch (Exception e) { Error(owner, e.ToString()); }
                    if (always != null) always();
                });
            }
            catch (InvalidOperationException) { }
        });
    }

    public static void Error(IWin32Window owner, string text)
    {
        MessageBox.Show(owner, text, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }

    public static void Info(IWin32Window owner, string text)
    {
        MessageBox.Show(owner, text, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    public static bool Confirm(IWin32Window owner, string text)
    {
        return MessageBox.Show(owner, text, "Memi", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.OK;
    }

    // Grey hint text inside an empty text box.
    public static void Cue(TextBox box, string text)
    {
        box.HandleCreated += delegate { SendMessage(box.Handle, 0x1501, (IntPtr)1, text); }; // EM_SETCUEBANNER
    }

    // The UAC shield on a button (needs FlatStyle.System).
    public static void Shield(Button b, bool on)
    {
        b.FlatStyle = FlatStyle.System;
        if (b.IsHandleCreated) SendMessage(b.Handle, 0x160C, IntPtr.Zero, (IntPtr)(on ? 1 : 0)); // BCM_SETSHIELD
        else b.HandleCreated += delegate { SendMessage(b.Handle, 0x160C, IntPtr.Zero, (IntPtr)(on ? 1 : 0)); };
    }

    public static Label Label(string text)
    {
        return new Label { Text = text, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(3, 6, 3, 3) };
    }

    public static Label Note(string text)
    {
        return new Label { Text = text, AutoSize = true, ForeColor = SystemColors.GrayText, Margin = new Padding(3, 2, 3, 6), MaximumSize = new Size(Px(860), 0) };
    }

    public static Button Button(string text, EventHandler click)
    {
        var b = new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, MinimumSize = new Size(Px(84), 0), Padding = new Padding(Px(6), 0, Px(6), 0) };
        if (click != null) b.Click += click;
        return b;
    }

    public static TableLayoutPanel Grid(int columns)
    {
        var t = new TableLayoutPanel { ColumnCount = columns, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Dock = DockStyle.Top, Padding = new Padding(0) };
        return t;
    }

    public static FlowLayoutPanel Row()
    {
        return new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false, Dock = DockStyle.Top, Margin = new Padding(0) };
    }

    public static GroupBox Group(string text, Control content)
    {
        var g = new GroupBox { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Dock = DockStyle.Top, Padding = new Padding(Px(10), Px(6), Px(10), Px(8)) };
        content.Dock = DockStyle.Top;
        g.Controls.Add(content);
        return g;
    }

    public static ComboBox Combo(bool editable, params Item[] items)
    {
        var c = new ComboBox { DropDownStyle = editable ? ComboBoxStyle.DropDown : ComboBoxStyle.DropDownList, Width = Px(170) };
        c.Items.AddRange(items);
        return c;
    }

    public static void Select(ComboBox c, string value)
    {
        foreach (object o in c.Items)
        {
            var i = o as Item;
            if (i != null && i.Value == value) { c.SelectedItem = o; return; }
        }
        if (c.DropDownStyle == ComboBoxStyle.DropDown) c.Text = value;
        else if (c.Items.Count > 0) c.SelectedIndex = 0;
    }

    public static string Value(ComboBox c)
    {
        var i = c.SelectedItem as Item;
        if (i != null && (c.DropDownStyle == ComboBoxStyle.DropDownList || c.Text == i.Text)) return i.Value;
        return c.Text.Trim();
    }

    public static ListView List(params object[] columns) // name, width, name, width…
    {
        var l = new ListView { View = View.Details, FullRowSelect = true, HideSelection = false, Dock = DockStyle.Fill, GridLines = false };
        for (int i = 0; i + 1 < columns.Length; i += 2) l.Columns.Add((string)columns[i], Px((int)columns[i + 1]));
        return l;
    }

    // Last column takes the remaining width.
    public static void FillLastColumn(ListView l)
    {
        l.Resize += delegate
        {
            if (l.Columns.Count == 0) return;
            int used = 0;
            for (int i = 0; i < l.Columns.Count - 1; i++) used += l.Columns[i].Width;
            int w = l.ClientSize.Width - used - 2;
            if (w > Px(120)) l.Columns[l.Columns.Count - 1].Width = w;
        };
    }

    // A one-field input box; null when cancelled.
    public static string Prompt(IWin32Window owner, string title, string label, string initial)
    {
        using (var f = new Form { Text = title, FormBorderStyle = FormBorderStyle.FixedDialog, MinimizeBox = false, MaximizeBox = false, ShowInTaskbar = false,
            StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Font = SystemFonts.MessageBoxFont, Padding = new Padding(Px(10)) })
        {
            var t = Grid(1);
            var box = new TextBox { Text = initial ?? "", Width = Px(420) };
            var ok = Button(L.T("ok"), null);
            ok.DialogResult = DialogResult.OK;
            var cancel = Button(L.T("cancel"), null);
            cancel.DialogResult = DialogResult.Cancel;
            var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            buttons.Controls.Add(cancel);
            buttons.Controls.Add(ok);
            t.Controls.Add(Label(label));
            t.Controls.Add(box);
            t.Controls.Add(buttons);
            f.Controls.Add(t);
            f.AcceptButton = ok;
            f.CancelButton = cancel;
            return f.ShowDialog(owner) == DialogResult.OK ? box.Text.Trim() : null;
        }
    }
}
