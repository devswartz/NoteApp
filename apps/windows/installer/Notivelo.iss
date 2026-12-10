; Inno Setup script for the direct-download Notivelo installer (unpackaged, self-contained app, per-user, no admin).
; Built by .github/workflows/windows.yml (job `windows`, "Installer" steps) and the release workflow on main (desktop.yml, job windows-native) with:
;   ISCC /DAppVersion=1.2.3.4 /DArch=x64|arm64 /DSourceDir=<publish dir> /DOutDir=<dir> Notivelo.iss
; The AppId below must never change: it is how a newer setup finds and upgrades the installed copy.

#ifndef AppVersion
  #define AppVersion "0.0.1.0"
#endif
#ifndef Arch
  #define Arch "x64"
#endif
#ifndef SourceDir
  #error SourceDir is required
#endif
#ifndef OutDir
  #define OutDir "."
#endif

[Setup]
AppId={{8B4C2E1A-6D3F-4A57-9E0B-5C7D1F2A9B34}
AppName=Notivelo
AppVersion={#AppVersion}
AppVerName=Notivelo {#AppVersion}
AppPublisher=Notivelo
AppPublisherURL=https://notiveloapp.com
AppSupportURL=https://notiveloapp.com/support
VersionInfoVersion={#AppVersion}
; Per user: installs to %LOCALAPPDATA%\Programs\Notivelo, writes HKCU only, never asks for admin.
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Notivelo
DefaultGroupName=Notivelo
DisableProgramGroupPage=yes
DisableDirPage=yes
UninstallDisplayIcon={app}\Notivelo.exe
UninstallDisplayName=Notivelo
OutputDir={#OutDir}
OutputBaseFilename=Notivelo-Setup-{#Arch}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
#if Arch == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif
; SignTool: added by CI only when signing (a wrapper .iss that #includes this one adds SignTool=nvsign + SignedUninstaller=yes and
; ISCC gets /Snvsign=...), so this script needs no change to sign. CI signs the app's own PE files before ISCC packs them.

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "README.txt"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Notivelo"; Filename: "{app}\Notivelo.exe"
Name: "{group}\Uninstall Notivelo"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Notivelo"; Filename: "{app}\Notivelo.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Notivelo.exe"; Description: "Start Notivelo"; Flags: nowait postinstall skipifsilent
; A silent update from the app's own updater (UpdateRules.InstallCommand passes /SILENT ... /RELAUNCH) starts the app again when done.
; Other silent installs (/VERYSILENT in CI's smoke test, admins) do not start it.
Filename: "{app}\Notivelo.exe"; Flags: nowait; Check: RelaunchRequested

[Code]
function RelaunchRequested: Boolean;
var
  I: Integer;
begin
  Result := False;
  if not WizardSilent then Exit;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/RELAUNCH') = 0 then Result := True;
end;
