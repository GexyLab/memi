; Inno Setup 6 script for the Memi Windows installer. Built by packaging\build.ps1:
;   ISCC /DAppVersion=x.y.z /DStageDir=<build\stage> memi.iss
; Installs to {app} (C:\Program Files\Memi), writes %ProgramData%\Memi\config.json on first install,
; registers the "memi" Windows service (WinSW) running as the virtual account NT SERVICE\memi, which may modify
; {app} (it installs the online updates) and writes %ProgramData%\Memi\logs and \state,
; and installs memi-tray.exe: the status icon, started at sign-in for every user, and the Memi window
; (Start menu entry "Memi"). Languages: English, Italian, and Russian / Chinese (Simplified) when the
; compiler ships their message files.
; Silent install: Memi-Setup-x.y.z.exe /VERYSILENT /SUPPRESSMSGBOXES /TASKS=addtopath /DATADIR=<folder>

#ifndef AppVersion
  #error AppVersion is required: /DAppVersion=x.y.z
#endif
#ifndef StageDir
  #error StageDir is required: /DStageDir=<folder>
#endif

#define ServiceName "memi"
#define ServiceAccount "NT SERVICE\memi"

[Setup]
AppId={{B0E6A2F4-6C1D-4E8B-9A57-3F2D8C4E1A90}
AppName=Memi (Agentic Memory)
AppVersion={#AppVersion}
AppVerName=Memi (Agentic Memory) {#AppVersion}
AppPublisher=Eugenio Liguori
AppPublisherURL=https://github.com/GexyLab/memi
AppSupportURL=https://github.com/GexyLab/memi/issues
AppUpdatesURL=https://github.com/GexyLab/memi/releases
VersionInfoVersion={#AppVersion}
DefaultDirName={autopf}\Memi
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
LicenseFile={#StageDir}\LICENSE.txt
OutputBaseFilename=Memi-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ChangesEnvironment=yes
CloseApplications=no
UninstallDisplayName=Memi (Agentic Memory) {#AppVersion}
UninstallDisplayIcon={app}\memi-tray.exe
SetupIconFile={#StageDir}\memi.ico
SetupLogging=yes

#define HaveRussian FileExists(CompilerPath + "Languages\Russian.isl")
#define HaveChinese FileExists(CompilerPath + "Languages\ChineseSimplified.isl")

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"
#if HaveRussian
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
#endif
#if HaveChinese
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
#endif

[CustomMessages]
en.AddToPath=Add the amem command to the system PATH
it.AddToPath=Aggiungi il comando amem al PATH di sistema
en.DataDirCaption=Memory data folder
it.DataDirCaption=Cartella dei dati della memoria
en.DataDirDescription=Where should Memi keep its memory database?
it.DataDirDescription=Dove deve tenere Memi il database della memoria?
en.DataDirText=Memi keeps memory.db in this folder. If the older folder .agent-memory is next to it, setup moves it here, so existing memory is kept. The Memi service (account NT SERVICE\memi) gets write access to it. You can change it later in the Memi window (Settings tab).
it.DataDirText=Memi tiene memory.db in questa cartella. Se accanto c'è la vecchia cartella .agent-memory, l'installazione la sposta qui, così la memoria esistente resta. Il servizio Memi (account NT SERVICE\memi) riceve il permesso di scriverci. Si può cambiare in seguito nella finestra di Memi (scheda Impostazioni).
en.StartFailed=The Memi service did not start. See the logs in %1 and check the configuration with: amem config check
it.StartFailed=Il servizio Memi non si è avviato. Vedi i log in %1 e controlla la configurazione con: amem config check
en.InstallFailed=Registering the Memi service failed (code %1). See the setup log.
it.InstallFailed=La registrazione del servizio Memi non è riuscita (codice %1). Vedi il log dell'installazione.
en.OpenMemi=Open Memi
it.OpenMemi=Apri Memi
#if HaveRussian
ru.AddToPath=Добавить команду amem в системную переменную PATH
ru.DataDirCaption=Папка данных памяти
ru.DataDirDescription=Где Memi хранить базу данных памяти?
ru.DataDirText=Memi хранит memory.db в этой папке. Если рядом есть старая папка .agent-memory, программа установки переместит её сюда, и существующая память сохранится. Служба Memi (учётная запись NT SERVICE\memi) получит право записи в неё. Позже это можно изменить в окне Memi (вкладка «Настройки»).
ru.StartFailed=Служба Memi не запустилась. Посмотрите журналы в %1 и проверьте конфигурацию командой: amem config check
ru.InstallFailed=Не удалось зарегистрировать службу Memi (код %1). Подробности в журнале установки.
ru.OpenMemi=Открыть Memi
#endif
#if HaveChinese
zh.AddToPath=将 amem 命令添加到系统 PATH
zh.DataDirCaption=记忆数据文件夹
zh.DataDirDescription=Memi 应将记忆数据库保存在哪里？
zh.DataDirText=Memi 将 memory.db 保存在此文件夹中。如果旁边存在旧文件夹 .agent-memory，安装程序会将其移到这里，以保留现有记忆。Memi 服务（帐户 NT SERVICE\memi）将获得该文件夹的写入权限。以后可以在 Memi 窗口（“设置”选项卡）中更改。
zh.StartFailed=Memi 服务未能启动。请查看 %1 中的日志，并使用以下命令检查配置：amem config check
zh.InstallFailed=注册 Memi 服务失败（代码 %1）。请查看安装日志。
zh.OpenMemi=打开 Memi
#endif

[Tasks]
Name: "addtopath"; Description: "{cm:AddToPath}"

[Dirs]
Name: "{commonappdata}\Memi"; Flags: uninsneveruninstall
Name: "{commonappdata}\Memi\logs"; Flags: uninsneveruninstall
Name: "{commonappdata}\Memi\state"; Flags: uninsneveruninstall

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; What online updates left: the installer brings a complete app\ and modules\, and a rollback must never put back
; files older than the installer's.
Type: filesandordirs; Name: "{app}\.update"
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\modules"
; Shortcuts of 0.3.0: a Start menu folder and a localized sign-in shortcut.
Type: filesandordirs; Name: "{autoprograms}\Memi"
Type: files; Name: "{commonstartup}\Memi status icon.lnk"
Type: files; Name: "{commonstartup}\Icona di stato di Memi.lnk"

[UninstallDelete]
; Files that online updates added (setup does not know them).
Type: filesandordirs; Name: "{app}\.update"
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\modules"

[Icons]
; The Memi window (starts the status icon too), and the status icon for every user at sign-in.
Name: "{autoprograms}\Memi"; Filename: "{app}\memi-tray.exe"; Parameters: "--open"
Name: "{commonstartup}\Memi"; Filename: "{app}\memi-tray.exe"

[Run]
Filename: "{app}\memi-tray.exe"; Flags: nowait runasoriginaluser
Filename: "{app}\memi-tray.exe"; Parameters: "--open"; Description: "{cm:OpenMemi}"; Flags: postinstall nowait runasoriginaluser skipifsilent

[Code]
const
  EnvKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';

var
  DataDirPage: TInputDirWizardPage;

function ConfigFile: String;
begin
  Result := ExpandConstant('{commonappdata}\Memi\config.json');
end;

function RunHidden(const Exe, Params: String): Integer;
var
  Rc: Integer;
begin
  if not Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, Rc) then Rc := -1;
  Log(Format('run "%s" %s -> %d', [Exe, Params, Rc]));
  Result := Rc;
end;

function ServiceExists: Boolean;
begin
  Result := RunHidden(ExpandConstant('{sys}\sc.exe'), 'query {#ServiceName}') = 0;
end;

procedure InitializeWizard;
var
  D: String;
begin
  DataDirPage := CreateInputDirPage(wpSelectDir, CustomMessage('DataDirCaption'),
    CustomMessage('DataDirDescription'), CustomMessage('DataDirText'), False, '');
  DataDirPage.Add('');
  D := ExpandConstant('{param:DATADIR|}');
  if D = '' then D := ExpandConstant('{%USERPROFILE}') + '\.memi';
  DataDirPage.Values[0] := D;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  // On upgrade the existing config (and its dataDir) is kept.
  Result := (PageID = DataDirPage.ID) and FileExists(ConfigFile);
end;

// dataDir of an existing config.json (best effort: plain absolute paths).
function ConfiguredDataDir: String;
var
  Lines: TArrayOfString;
  I, P: Integer;
  S: String;
begin
  Result := '';
  if not LoadStringsFromFile(ConfigFile, Lines) then exit;
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    S := Lines[I];
    P := Pos('"dataDir"', S);
    if P > 0 then
    begin
      S := Copy(S, P + 9, MaxInt);
      P := Pos('"', S);
      if P = 0 then exit;
      S := Copy(S, P + 1, MaxInt);
      P := Pos('"', S);
      if P = 0 then exit;
      S := Copy(S, 1, P - 1);
      StringChangeEx(S, '\\', '\', True);
      StringChangeEx(S, '/', '\', True);
      Result := S;
      exit;
    end;
  end;
end;

procedure WriteConfig(const DataDir: String);
var
  Lines: TArrayOfString;
  I: Integer;
  D: String;
begin
  if FileExists(ConfigFile) then exit;
  if not LoadStringsFromFile(ExpandConstant('{app}\config.default.json'), Lines) then
    RaiseException('cannot read the config template');
  D := DataDir;
  StringChangeEx(D, '\', '/', True);
  for I := 0 to GetArrayLength(Lines) - 1 do
    StringChangeEx(Lines[I], '__DATA_DIR__', D, True);
  if not SaveStringsToUTF8File(ConfigFile, Lines, False) then
    RaiseException('cannot write ' + ConfigFile);
  Log('wrote ' + ConfigFile + ' with dataDir ' + D);
end;

// amem with the installed Node.js, e.g. to change a setting: exit code.
function Amem(const Args: String): Integer;
begin
  Result := RunHidden(ExpandConstant('{app}\node\node.exe'), '--no-warnings "' + ExpandConstant('{app}\app\bin\amem.js') + '" ' + Args);
end;

function SetDataDir(const Dir: String): Boolean;
var
  S: String;
begin
  S := Dir;
  StringChangeEx(S, '\', '/', True);
  Result := Amem('config set dataDir "' + S + '" --machine') = 0;
end;

// Since 0.4.0 the data folder is called .memi. When the configured folder is <profile>\.agent-memory, or
// <profile>\.memi while only the older folder exists, the older folder is moved to .memi and dataDir follows.
// Nothing may hold it open (the service is stopped by now): if the move fails, the older folder stays in use.
// Returns the folder in use.
function MigrateDataDir(const D: String): String;
var
  Base, OldDir, NewDir, Actual: String;
begin
  Result := RemoveBackslash(D);
  Base := ExtractFilePath(Result);
  OldDir := Base + '.agent-memory';
  NewDir := Base + '.memi';
  if (CompareText(Result, OldDir) <> 0) and (CompareText(Result, NewDir) <> 0) then exit;
  if DirExists(NewDir) or not DirExists(OldDir) then exit;
  if RenameFile(OldDir, NewDir) then
  begin
    Actual := NewDir;
    Log('moved the data folder ' + OldDir + ' to ' + NewDir);
  end
  else
  begin
    Actual := OldDir;
    Log('the data folder ' + OldDir + ' is in use: kept');
  end;
  if CompareText(Actual, Result) = 0 then exit;
  if SetDataDir(Actual) then Result := Actual
  else if Actual = NewDir then
  begin
    Log('dataDir not updated: data folder moved back');
    RenameFile(NewDir, OldDir);
    Result := OldDir;
    SetDataDir(OldDir);
  end;
end;

procedure Grant(const Path, Rights: String);
begin
  if RunHidden(ExpandConstant('{sys}\icacls.exe'),
    '"' + RemoveBackslashUnlessRoot(Path) + '" /grant "{#ServiceAccount}:' + Rights + '" /T /C /Q') <> 0 then
    Log('icacls failed on ' + Path);
end;

procedure AddToPath(const Dir: String);
var
  P: String;
begin
  if not RegQueryStringValue(HKLM, EnvKey, 'Path', P) then P := '';
  if Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(P) + ';') > 0 then exit;
  if (P <> '') and (P[Length(P)] <> ';') then P := P + ';';
  RegWriteExpandStringValue(HKLM, EnvKey, 'Path', P + Dir);
end;

procedure RemoveFromPath(const Dir: String);
var
  P: String;
  I: Integer;
begin
  if not RegQueryStringValue(HKLM, EnvKey, 'Path', P) then exit;
  P := ';' + P + ';';
  I := Pos(';' + Uppercase(Dir) + ';', Uppercase(P));
  if I = 0 then exit;
  Delete(P, I, Length(Dir) + 1);
  P := Copy(P, 2, Length(P) - 2);
  RegWriteExpandStringValue(HKLM, EnvKey, 'Path', P);
end;

// The status icon runs in every signed-in session: close it so its exe can be replaced or removed.
procedure StopTray;
begin
  RunHidden(ExpandConstant('{sys}\taskkill.exe'), '/f /im memi-tray.exe');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  // Upgrade: stop the status icon and the running service so their files can be replaced.
  StopTray;
  if ServiceExists then RunHidden(ExpandConstant('{sys}\net.exe'), 'stop {#ServiceName}');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  D, Svc: String;
  Rc: Integer;
begin
  if CurStep <> ssPostInstall then exit;
  if FileExists(ConfigFile) then D := ConfiguredDataDir else D := DataDirPage.Values[0];
  WriteConfig(DataDirPage.Values[0]);
  if D <> '' then D := MigrateDataDir(D);

  Svc := ExpandConstant('{app}\memi-service.exe');
  if not ServiceExists then
  begin
    Rc := RunHidden(Svc, 'install');
    if Rc <> 0 then
    begin
      SuppressibleMsgBox(FmtMessage(CustomMessage('InstallFailed'), [IntToStr(Rc)]), mbError, MB_OK, IDOK);
      exit;
    end;
  end;
  // Least privilege: a virtual service account instead of LocalSystem.
  RunHidden(ExpandConstant('{sys}\sc.exe'), 'config {#ServiceName} obj= "{#ServiceAccount}"');
  // Modify on the program folder: the service installs the online updates itself (design decision 4).
  Grant(ExpandConstant('{app}'), '(OI)(CI)M');
  Grant(ExpandConstant('{commonappdata}\Memi'), '(OI)(CI)RX');
  Grant(ExpandConstant('{commonappdata}\Memi\logs'), '(OI)(CI)M');
  Grant(ExpandConstant('{commonappdata}\Memi\state'), '(OI)(CI)M');
  if (D <> '') and (Pos('%', D) = 0) and (Copy(D, 1, 1) <> '~') then
  begin
    ForceDirectories(D);
    Grant(D, '(OI)(CI)M');
  end
  else
    Log('dataDir "' + D + '" not a plain path: grant NT SERVICE\memi write access to it by hand');

  if WizardIsTaskSelected('addtopath') then AddToPath(ExpandConstant('{app}'));

  if RunHidden(Svc, 'start') <> 0 then
    SuppressibleMsgBox(FmtMessage(CustomMessage('StartFailed'), [ExpandConstant('{commonappdata}\Memi\logs')]), mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usUninstall then exit;
  StopTray;
  RunHidden(ExpandConstant('{sys}\net.exe'), 'stop {#ServiceName}');
  RunHidden(ExpandConstant('{app}\memi-service.exe'), 'uninstall');
  RemoveFromPath(ExpandConstant('{app}'));
  // Config (%ProgramData%\Memi) and memory data are kept on purpose.
end;
