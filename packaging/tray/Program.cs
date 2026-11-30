// Memi for the Windows desktop: the status icon in the notification area and the Memi window (settings, memory,
// cloud sync, log, about). Built with the .NET Framework C# compiler (C# 5) by packaging\build.ps1, no dependencies.
//   memi-tray.exe                     status icon (one per user session)
//   memi-tray.exe --open              show the Memi window (starts the icon when it is not running)
//   memi-tray.exe --relaunch [--open] (started by an icon whose exe an update replaced) wait for it to close, then run
//   memi-tray.exe --update apply|rollback   (run elevated by the window) amem update apply / rollback
//   memi-tray.exe --edit-settings     open the computer settings file in Notepad as administrator
//   memi-tray.exe --restart-service   restart the service (asks for administrator rights)
//   memi-tray.exe --apply-settings <base64 JSON>   (run elevated by the window) save computer settings, restart
//   memi-tray.exe --write-icon <f>    write the application icon (.ico), used by the build
//   memi-tray.exe --probe <f>         write what the icon would show (state, address, settings check) to <f>
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class Program
{
    // MEMI_TRAY_ID (tests only): a second, separate icon next to the installed one.
    static readonly string Id = Environment.GetEnvironmentVariable("MEMI_TRAY_ID") ?? "";
    public static readonly string MutexName = "Local\\MemiTray" + Id;
    public static readonly string OpenEventName = "Local\\MemiTrayOpen" + Id;

    [DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(int processId);

    [STAThread]
    static int Main(string[] args)
    {
        string mode = args.Length > 0 ? args[0] : "";
        try
        {
            if (mode == "--write-icon") { Art.WriteIco(args[1]); return 0; }
            if (mode == "--probe") return TrayContext.Probe(args[1]);
            L.Init();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (mode == "--edit-settings") return Actions.EditSettings() ? 0 : 1;
            if (mode == "--restart-service") return Actions.RestartService() ? 0 : 1;
            if (mode == "--apply-settings") return Actions.ApplySettings(args.Length > 1 ? args[1] : "");
            if (mode == "--update") return Actions.RunUpdate(args.Length > 1 ? args[1] : "");

            bool relaunch = Array.IndexOf(args, "--relaunch") >= 0;
            bool open = Array.IndexOf(args, "--open") >= 0;
            if (open && !relaunch && SignalRunningIcon()) return 0;
            bool created;
            using (var mutex = new Mutex(true, MutexName, out created))
            {
                if (!created && relaunch)
                {
                    try { created = mutex.WaitOne(30000); }
                    catch (AbandonedMutexException) { created = true; }
                }
                if (!created) return 0; // already running in this session (an older icon, without a window)
                Application.Run(new TrayContext(open));
                GC.KeepAlive(mutex);
            }
            return 0;
        }
        catch (Exception e)
        {
            if (mode != "--write-icon") MessageBox.Show(e.Message, "Memi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // The icon of this session is running: ask it to show the window. This process was started by the user
    // (Start menu), so it may hand the foreground to the icon's window.
    static bool SignalRunningIcon()
    {
        EventWaitHandle ev;
        try { ev = EventWaitHandle.OpenExisting(OpenEventName); }
        catch (WaitHandleCannotBeOpenedException) { return false; }
        using (ev)
        {
            AllowSetForegroundWindow(-1); // ASFW_ANY
            ev.Set();
        }
        return true;
    }
}
