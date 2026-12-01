#ifndef BundleDir
  #error Supply /DBundleDir=... containing client.zip
#endif
#ifndef OutputPath
  #error Supply /DOutputPath=...
#endif

[Setup]
AppId=BoyhouseSkyrimMultiplayer
AppName=Boyhouse Skyrim Multiplayer
AppVersion=2026.11.30
DefaultDirName={localappdata}\Boyhouse Skyrim Multiplayer
CreateAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
Uninstallable=no
CreateUninstallRegKey=no
UsePreviousAppDir=no
DisableWelcomePage=no
OutputDir={#OutputPath}
OutputBaseFilename=Boyhouse-Skyrim-Setup
WizardStyle=modern
SetupLogging=yes
Compression=zip
SolidCompression=no
CloseApplications=no

[Files]
Source: "{#BundleDir}\client.zip"; Flags: dontcopy nocompression
Source: "Bootstrap.ps1"; Flags: dontcopy
Source: "Stage-Prerequisites.ps1"; Flags: dontcopy
Source: "Profile-Settings.ps1"; Flags: dontcopy

[Messages]
WelcomeLabel2=Set up a separate Boyhouse multiplayer profile from the English Steam edition of Skyrim Special Edition 1.7.104.%n%nAllow about 20 GB for the game folder. Setup downloads Mod Organizer 2 and installs the Microsoft Visual C++ and DirectX runtimes if needed.
FinishedLabel=Your multiplayer profile is ready. Open Play Boyhouse in its install folder to play. Boyhouse settings lets you change the server later.

[Code]
var
  Paths: TInputDirWizardPage;
  Downloads: TInputFileWizardPage;
  Server: TInputQueryWizardPage;
  Progress: TOutputProgressWizardPage;
  OfferedDownload: Boolean;

function GameInLibrary(LibraryPath: String): String;
var Candidate: String;
begin
  Candidate := AddBackslash(LibraryPath) + 'steamapps\common\Skyrim Special Edition';
  if FileExists(AddBackslash(Candidate) + 'SkyrimSE.exe') then Result := Candidate else Result := '';
end;

function NeedRestart: Boolean;
begin
  Result := FileExists(ExpandConstant('{tmp}\restart-needed'));
end;

function DetectGame: String;
var
  Library, Line, Value: String;
  Lines: TArrayOfString;
  I, Start, Last: Integer;
begin
  Result := '';
  if RegQueryStringValue(HKLM32, 'SOFTWARE\Bethesda Softworks\Skyrim Special Edition', 'Installed Path', Value) then
    if FileExists(AddBackslash(Value) + 'SkyrimSE.exe') then begin Result := Value; exit; end;
  if not RegQueryStringValue(HKCU, 'Software\Valve\Steam', 'SteamPath', Library) then
    if not RegQueryStringValue(HKLM32, 'SOFTWARE\Valve\Steam', 'InstallPath', Library) then exit;
  StringChangeEx(Library, '/', '\', True);
  Result := GameInLibrary(Library);
  if Result <> '' then exit;
  if not LoadStringsFromFile(AddBackslash(Library) + 'steamapps\libraryfolders.vdf', Lines) then exit;
  for I := 0 to GetArrayLength(Lines) - 1 do begin
    Line := Trim(Lines[I]);
    if Pos('"path"', Line) = 1 then begin
      Delete(Line, 1, 6);
      Start := Pos('"', Line);
      if Start = 0 then continue;
      Delete(Line, 1, Start);
      Last := Pos('"', Line);
      if Last = 0 then continue;
      Value := Copy(Line, 1, Last - 1);
      StringChangeEx(Value, '\\', '\', True);
      Result := GameInLibrary(Value);
      if Result <> '' then exit;
    end;
  end;
end;

procedure DownloadPageClick(Sender: TObject);
var Url: String; Err: Integer;
begin
  Url := 'https://www.nexusmods.com/skyrimspecialedition/mods/30379?tab=files&file_id=795992';
  if not ShellExec('open', Url, '', '', SW_SHOWNORMAL, ewNoWait, Err) then
    MsgBox('Open this download page in your browser:' + #13#10 + Url, mbInformation, MB_OK);
end;

procedure AddSkseButton;
var Button: TNewButton;
begin
  Button := TNewButton.Create(Downloads);
  Button.Parent := Downloads.Surface;
  Button.Caption := 'Open Nexus download';
  Button.Left := Downloads.Edits[0].Left;
  Button.Top := Downloads.Edits[0].Top + Downloads.Edits[0].Height + ScaleY(14);
  Button.Width := ScaleX(152);
  Button.Height := ScaleY(27);
  Button.OnClick := @DownloadPageClick;
end;

procedure InitializeWizard;
var Game, Dest: String;
begin
  Paths := CreateInputDirPage(wpWelcome, 'Game folders', 'Choose your Steam installation and a separate multiplayer folder.',
    'Your original game supplies the Skyrim files. Choose an empty folder for Boyhouse or an existing Boyhouse profile to repair.', False, '');
  Paths.Add('Skyrim folder containing SkyrimSE.exe');
  Paths.Add('Boyhouse multiplayer folder');
  Game := ExpandConstant('{param:GAME|}');
  if Game = '' then Game := DetectGame;
  Dest := ExpandConstant('{param:PROFILE|}');
  if Dest = '' then Dest := ExpandConstant('{localappdata}\Boyhouse Skyrim Multiplayer\Profile');
  Paths.Values[0] := Game;
  Paths.Values[1] := Dest;
  Downloads := CreateInputFilePage(Paths.ID, 'Download Skyrim Script Extender', 'Setup needs one download from Nexus Mods.',
    'Sign in on the page that opens, choose Slow download and save the file to Downloads. When it finishes, return here and click Next. Setup will unpack and install it.');
  Downloads.Add('Only if you saved the file somewhere else, select it here:', 'SKSE archive|*.7z|All files|*.*', '.7z');
  Downloads.Values[0] := ExpandConstant('{param:SKSE|}');
  AddSkseButton;
  Server := CreateInputQueryPage(Downloads.ID, 'Multiplayer server', 'Optional custom server',
    'Leave the address blank to play on Boyhouse. For a custom server, enter the details from your host.');
  Server.Add('Server hostname or IP address (optional)', False);
  Server.Add('Game port', False);
  Server.Add('HTTP manifest base URL (optional, supplied by the host)', False);
  Server.Values[0] := ExpandConstant('{param:SERVER|}');
  Server.Values[1] := ExpandConstant('{param:PORT|17787}');
  Server.Values[2] := ExpandConstant('{param:HTTPURL|}');
  Progress := CreateOutputProgressPage('Installing Boyhouse', 'Setup is preparing your multiplayer profile.');
end;

function SkseReady: Boolean;
var
  Input: TArrayOfString;
  Tmp, Params: String;
  Code: Integer;
begin
  Tmp := ExpandConstant('{tmp}');
  ExtractTemporaryFile('Stage-Prerequisites.ps1');
  ExtractTemporaryFile('Profile-Settings.ps1');
  SetArrayLength(Input, 2);
  Input[0] := Paths.Values[0];
  Input[1] := Downloads.Values[0];
  if not SaveStringsToUTF8File(Tmp + '\skse-check.txt', Input, False) then
    RaiseException('Setup could not prepare the SKSE check.');
  Params := '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    Tmp + '\Stage-Prerequisites.ps1" -ProbeFile "' + Tmp + '\skse-check.txt"';
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Params, Tmp, SW_HIDE, ewWaitUntilTerminated, Code) then
    RaiseException('Windows PowerShell could not start.');
  Result := Code = 0;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if PageID = Downloads.ID then begin
    if WizardSilent then Result := True else Result := SkseReady;
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = Downloads.ID) and not WizardSilent and not OfferedDownload then begin
    OfferedDownload := True;
    DownloadPageClick(nil);
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = Downloads.ID) and not WizardSilent then begin
    Result := SkseReady;
    if not Result then
      MsgBox('Setup is still looking for the official SKSE64 2.3.1 Steam download. Wait for it to finish, or select the downloaded .7z here if you saved it elsewhere.', mbInformation, MB_OK);
  end;
end;

procedure SetupOutput(const S: String; const IsError, FirstLine: Boolean);
begin
  Log(S);
  if Pos('STATUS ', S) = 1 then Progress.SetText(Copy(S, 8, MaxInt), '');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Options, Details: TArrayOfString;
  Tmp, Exe, Params, Msg: String;
  Code, I: Integer;
begin
  Result := '';
  if not FileExists(AddBackslash(Paths.Values[0]) + 'SkyrimSE.exe') then begin
    Result := 'Choose the Steam folder containing SkyrimSE.exe.'; exit;
  end;
  if Trim(Paths.Values[1]) = '' then begin Result := 'Choose a multiplayer folder.'; exit; end;
  if (StrToIntDef(Server.Values[1], 0) < 1) or (StrToIntDef(Server.Values[1], 0) > 65535) then begin
    Result := 'Enter a game port between 1 and 65535.'; exit;
  end;
  Tmp := ExpandConstant('{tmp}');
  SetArrayLength(Options, 9);
  Options[0] := Paths.Values[0];
  Options[1] := Paths.Values[1];
  Options[2] := Downloads.Values[0];
  Options[3] := ExpandConstant('{param:ADDRESS|}');
  Options[4] := Trim(Server.Values[0]);
  Options[5] := Trim(Server.Values[1]);
  Options[6] := ExpandConstant('{param:NOSHORTCUT|0}');
  Options[7] := ExpandConstant('{param:ORGANIZER|}');
  Options[8] := Trim(Server.Values[2]);
  for I := 0 to GetArrayLength(Options)-1 do
    if (Pos(#13, Options[I]) <> 0) or (Pos(#10, Options[I]) <> 0) then begin
      Result := 'Setup fields must each fit on one line.'; exit;
    end;
  Progress.SetText('Unpacking setup files', '');
  Progress.Show;
  try
    if not SaveStringsToUTF8File(Tmp + '\options.txt', Options, False) then
      RaiseException('Unable to save setup options.');
    DeleteFile(Tmp + '\failure.txt');
    ExtractTemporaryFile('client.zip');
    ExtractTemporaryFile('Bootstrap.ps1');
    Exe := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
    Params := '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + Tmp + '\Bootstrap.ps1" -SetupDirectory "' + Tmp + '"';
    if not ExecAndLogOutput(Exe, Params, Tmp, SW_HIDE, ewWaitUntilTerminated, Code, @SetupOutput) then
      RaiseException('Windows PowerShell could not start.');
    if Code <> 0 then begin
      Msg := 'Installation did not finish. See the setup log for details.';
      if LoadStringsFromFile(Tmp + '\failure.txt', Details) then
        if GetArrayLength(Details) > 0 then Msg := Details[0];
      Result := Msg;
      Log('Boyhouse setup failed: ' + Result);
    end;
  except
    Result := GetExceptionMessage;
  finally
    Progress.Hide;
  end;
end;
