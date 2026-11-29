; Inno Setup 6 script for the Memi Windows installer. Built by packaging\build.ps1:
;   ISCC /DAppVersion=x.y.z /DStageDir=<build\stage> memi.iss
; Installs to {app} (C:\Program Files\Memi), writes %ProgramData%\Memi\config.json on first install,
; registers the "memi" Windows service (WinSW) running as the virtual account NT SERVICE\memi,
; and installs the memi-tray.exe status icon, started at sign-in for every user.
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

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"

[CustomMessages]
en.AddToPath=Add the amem command to the system PATH
it.AddToPath=Aggiungi il comando amem al PATH di sistema
en.DataDirCaption=Memory data folder
it.DataDirCaption=Cartella dei dati della memoria
en.DataDirDescription=Where should Memi keep its memory database?
it.DataDirDescription=Dove deve tenere Memi il database della memoria?
en.DataDirText=Memi keeps memory.db in this folder. The default is the folder that the amem command and the AI client hooks already use, so existing memory is kept. The Memi service (account NT SERVICE\memi) gets write access to it. You can change it later in the dataDir setting of the configuration file in the ProgramData\Memi folder.
it.DataDirText=Memi tiene memory.db in questa cartella. Quella proposta è la cartella già usata dal comando amem e dagli hook dei client IA, così la memoria esistente resta dov'è. Il servizio Memi (account NT SERVICE\memi) riceve il permesso di scriverci. Si può cambiare in seguito con l'impostazione dataDir del file di configurazione nella cartella ProgramData\Memi.
en.StartFailed=The Memi service did not start. See the logs in %1 and check the configuration with: amem config check
it.StartFailed=Il servizio Memi non si è avviato. Vedi i log in %1 e controlla la configurazione con: amem config check
en.InstallFailed=Registering the Memi service failed (code %1). See the setup log.
it.InstallFailed=La registrazione del servizio Memi non è riuscita (codice %1). Vedi il log dell'installazione.
en.SettingsShortcut=Memi settings
it.SettingsShortcut=Impostazioni di Memi
en.TrayShortcut=Memi status icon
it.TrayShortcut=Icona di stato di Memi

[Tasks]
Name: "addtopath"; Description: "{cm:AddToPath}"

[Dirs]
Name: "{commonappdata}\Memi"; Flags: uninsneveruninstall
Name: "{commonappdata}\Memi\logs"; Flags: uninsneveruninstall

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Status icon in the notification area for every user, started at sign-in.
Name: "{commonstartup}\{cm:TrayShortcut}"; Filename: "{app}\memi-tray.exe"
Name: "{autoprograms}\Memi\{cm:TrayShortcut}"; Filename: "{app}\memi-tray.exe"
Name: "{autoprograms}\Memi\{cm:SettingsShortcut}"; Filename: "{app}\memi-tray.exe"; Parameters: "--edit-settings"

[Run]
Filename: "{app}\memi-tray.exe"; Flags: nowait runasoriginaluser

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
  if D = '' then D := ExpandConstant('{%USERPROFILE}') + '\.agent-memory';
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
  Grant(ExpandConstant('{app}'), '(OI)(CI)RX');
  Grant(ExpandConstant('{commonappdata}\Memi'), '(OI)(CI)RX');
  Grant(ExpandConstant('{commonappdata}\Memi\logs'), '(OI)(CI)M');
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
