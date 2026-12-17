; Inno Setup script: makes dist\Bookscan-Setup.exe from dist\Bookscan
#define AppVersion GetEnv("BOOKSCAN_VERSION")
#if AppVersion == ""
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{6F1C2B9E-6E2A-4F57-9C1D-B00C5CA11A11}
AppName=Bookscan
AppVersion={#AppVersion}
AppPublisher=Bookscan
DefaultDirName={localappdata}\Programs\Bookscan
DefaultGroupName=Bookscan
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=Bookscan-Setup
SetupIconFile=bookscan.ico
UninstallDisplayIcon={app}\Bookscan.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible

[Files]
Source: "..\dist\Bookscan\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\Bookscan"; Filename: "{app}\Bookscan.exe"
Name: "{userdesktop}\Bookscan"; Filename: "{app}\Bookscan.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Run]
Filename: "{app}\Bookscan.exe"; Description: "Start Bookscan"; Flags: nowait postinstall skipifsilent
