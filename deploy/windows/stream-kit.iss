; One entry point for first installation and in-place upgrade.
#ifndef PayloadRoot
  #error PayloadRoot is required
#endif
#ifndef SourceCommit
  #error SourceCommit is required
#endif
#ifndef ArtifactDir
  #error ArtifactDir is required
#endif
#ifndef InstallerSuffix
  #define InstallerSuffix ""
#endif
#ifndef ProductVersion
  #define ProductVersion "0.1.0-preview." + Copy(SourceCommit, 1, 12)
#endif
#ifndef WindowsProductVersion
  #define WindowsProductVersion "0.1.0.0"
#endif
#ifndef ProductArtifactPrefix
  #define ProductArtifactPrefix "stream-kit-preview-" + Copy(SourceCommit, 1, 12)
#endif
#ifdef AudioDriverRoot
  #error The proprietary audio-driver bundle is no longer supported
#endif
#ifdef UsbAudioDriverRoot
  #ifndef UsbAudioVendorId
    #error USB audio requires an explicit deployment vendor identity
  #endif
  #ifndef UsbAudioProductId
    #error USB audio requires an explicit deployment product identity
  #endif
#endif

[Setup]
AppId={{E7FD370E-32FD-4989-8FE8-C5F9D56187BC}
AppName=云端渲染服务端
AppVersion={#ProductVersion}
VersionInfoVersion={#WindowsProductVersion}
DefaultDirName={autopf}\StreamKit
DefaultGroupName=云端渲染服务端
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
ShowLanguageDialog=no
UsePreviousAppDir=no
UsePreviousTasks=no
CloseApplications=no
RestartApplications=no
RestartIfNeededByRun=no
Compression=lzma2
SolidCompression=yes
OutputDir={#ArtifactDir}
OutputBaseFilename={#ProductArtifactPrefix}-windows-amd64-setup{#InstallerSuffix}
UninstallDisplayIcon={app}\orchestrator\orchestrator.exe
SetupLogging=yes
SetupMutex=Global\StreamKit.WindowsSetup

[Languages]
Name: "zhcn"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#UpgradeEngine}"; DestName: "stream-kit-upgrade.exe"; Flags: dontcopy
Source: "{#PayloadRoot}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion; Check: IsFreshInstall
Source: "{#UpgradeLicense}"; DestName: "installer-engine-NOTICE.txt"; DestDir: "{app}"; Flags: ignoreversion
#ifdef UsbAudioDriverRoot
Source: "{#UsbAudioDriverRoot}\*"; DestDir: "{code:DriverDirectory}"; Flags: ignoreversion; Check: IsFreshInstall
#endif

[UninstallDelete]
#include UninstallInventory

[Registry]
Root: HKLM; Subkey: "Software\StreamKit"; ValueType: string; ValueName: "DataDirectory"; ValueData: "{code:DataDirectory}"; Flags: uninsdeletevalue

[Icons]
Name: "{group}\云端渲染服务端管理控制台"; Filename: "{code:ControlURL}"

[Run]
Filename: "{code:ControlURL}"; Description: "打开 云端渲染服务端管理控制台"; Flags: postinstall shellexec skipifsilent unchecked

[Code]
const
  HexDigits = '0123456789ABCDEF';
  ProductRegistration = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{E7FD370E-32FD-4989-8FE8-C5F9D56187BC}_is1';
  ProductState = 'Software\StreamKit';
  ServiceKey = 'SYSTEM\CurrentControlSet\Services\StreamKitOrchestrator';
var
  DataPage: TInputDirWizardPage;
  AdminPage: TInputQueryWizardPage;
  LastNativeError: String;
  AudioDriverRestartRequired: Boolean;
  PlatformSetupCompleted: Boolean;
  UpgradeMode: Boolean;
  InvalidRegistration: Boolean;
  UpgradeAttempted: Boolean;
  UpgradeRunning: Boolean;
  UpgradeProgramDirectory: String;
  UpgradeDataDirectory: String;
  UpgradeError: String;
  UpgradeControlURL: String;

function IsFreshInstall: Boolean;
begin
  Result := not UpgradeMode;
end;

function DriverDirectory(Param: String): String;
begin
  Result := ExpandConstant('{app}\drivers\usbip');
end;

function ControlURL(Param: String): String;
begin
  if UpgradeMode then Result := UpgradeControlURL
  else Result := 'http://127.0.0.1:' + ExpandConstant('{param:CONTROLPORT|9000}');
end;

function DataDirectory(Param: String): String;
begin
  if UpgradeMode then Result := UpgradeDataDirectory
  else Result := DataPage.Values[0];
end;

function Quoted(Value: String): String;
begin
  if Pos('"', Value) <> 0 then RaiseException('路径不得包含双引号。');
  Result := '"' + Value + '"';
end;

function JSONString(Value: String): String;
var I: Integer;
begin
  Result := '"';
  for I := 1 to Length(Value) do begin
    if (Value[I] = '"') or (Value[I] = '\') then
      Result := Result + '\' + Value[I]
    else if Ord(Value[I]) < 32 then
      Result := Result + '\u00' + HexDigits[(Ord(Value[I]) div 16) + 1] + HexDigits[(Ord(Value[I]) mod 16) + 1]
    else
      Result := Result + Value[I];
  end;
  Result := Result + '"';
end;

procedure InitializeWizard;
var HasService, HasProgram, HasData: Boolean;
begin
  HasService := RegKeyExists(HKLM, ServiceKey);
  HasProgram := RegQueryStringValue(HKLM, ProductRegistration, 'Inno Setup: App Path', UpgradeProgramDirectory);
  HasData := RegQueryStringValue(HKLM, ProductState, 'DataDirectory', UpgradeDataDirectory);
  UpgradeMode := HasService and HasProgram and HasData;
  InvalidRegistration := (HasService or HasProgram or HasData) and not UpgradeMode;
  if UpgradeMode then WizardForm.DirEdit.Text := UpgradeProgramDirectory;
  DataPage := CreateInputDirPage(wpSelectDir, '运行数据目录',
    '程序与运行数据分别保存',
    '选择新的数据目录。配置、应用和录音设备设置在卸载时保留。父目录必须已经存在。', False, '');
  DataPage.Add('数据目录：');
  DataPage.Values[0] := ExpandConstant('{param:DATADIR|{commonappdata}\StreamKit}');
  AdminPage := CreateInputQueryPage(DataPage.ID, '唯一管理员',
    '设置平台管理员账号', '密码至少 12 个字符。媒体组件的内部凭据由安装程序自动生成。');
  AdminPage.Add('用户名：', False);
  AdminPage.Add('密码：', True);
  AdminPage.Add('确认密码：', True);
  AdminPage.Values[0] := 'admin';
  WizardForm.FinishedLabel.Caption := '安装完成后，请在统一管理页面添加渲染应用、选择音频设备并配置访问地址。初始服务仅监听本机；远程麦克风需要 HTTPS。';
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := UpgradeMode and ((PageID = wpSelectDir) or
    (PageID = DataPage.ID) or (PageID = AdminPage.ID));
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if UpgradeMode and (CurPageID = wpReady) then begin
    WizardForm.ReadyLabel.Caption := '点击升级。现有应用、管理员、证书与观看链接将保留，服务会短暂停止并自动恢复。';
    WizardForm.NextButton.Caption := '升级';
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = AdminPage.ID) and not UpgradeMode and not WizardSilent then begin
    Result := (Trim(AdminPage.Values[0]) <> '') and (Length(UTF8Encode(AdminPage.Values[0])) <= 128) and
      (Length(AdminPage.Values[1]) >= 12) and (Length(UTF8Encode(AdminPage.Values[1])) <= 1024) and
      (AdminPage.Values[1] = AdminPage.Values[2]);
    if not Result then MsgBox('请填写用户名、至少 12 个字符的密码，并确认两次密码一致。', mbError, MB_OK);
  end;
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  if UpgradeRunning then begin
    Cancel := False;
    Confirm := False;
  end;
end;

#include "audio-driver.iss"
#include "upgrade-space.iss"

function InstalledDriverMatches(Name, Digest: String): Boolean;
var FileName: String;
begin
  FileName := AddBackslash(DriverDirectory('')) + Name;
  Result := FileExists(FileName) and (CompareText(GetSHA256OfFile(FileName), Digest) = 0);
end;

function BundledDriversMatchInstalled: Boolean;
begin
  Result := False;
#include UpgradeAudioInventory
  Result := True;
end;

procedure ExtractRuntimePayload;
var Extracted: Integer;
begin
  Extracted := 0;
#include UpgradePayloadInventory
end;

function RunUpgrade: String;
var Engine, Payload, Arguments, ReportFile, Line: String; ExitCode, I: Integer; Output: TExecOutput; Report: AnsiString;
begin
  if CompareText(ExpandConstant('{app}'), UpgradeProgramDirectory) <> 0 then begin
    Result := '升级必须使用已有程序目录。';
    Exit;
  end;
  if not BundledDriversMatchInstalled then begin
    Result := '当前驱动包与本安装包不同。已保留现有版本和服务。';
    Exit;
  end;
  Result := CheckUpgradeSpace(ExpandConstant('{tmp}'), UpgradeProgramDirectory,
    {#UpgradeEngineBytes}, {#UpgradePayloadBytes});
  if Result <> '' then Exit;
  ExtractTemporaryFile('stream-kit-upgrade.exe');
  ExtractRuntimePayload;
  { Recheck after extraction, including when the temporary volume could not be identified. }
  Result := RequireUpgradeSpace(UpgradeProgramDirectory, {#UpgradePayloadBytes});
  if Result <> '' then Exit;
  Result := '升级未完成。请查看安装日志确认服务状态。';
  Engine := ExpandConstant('{tmp}\stream-kit-upgrade.exe');
  Payload := ExpandConstant('{tmp}\') + '{app}';
  ReportFile := ExpandConstant('{tmp}\upgrade-result.json');
  if CompareText(GetSHA256OfFile(Engine), '{#UpgradeEngineSHA256}') <> 0 then begin
    Result := '安装包中的升级引擎校验失败。';
    Exit;
  end;
  Arguments := '--platform ' + Quoted(Payload) + ' --program-dir ' + Quoted(UpgradeProgramDirectory) +
    ' --data-dir ' + Quoted(UpgradeDataDirectory) + ' --origin auto' +
    ' --expected-commit {#SourceCommit} --expected-platform-sha256 {#PayloadManifestSHA256}' +
    ' --result ' + Quoted(ReportFile) + ' --apply';
  if not ExecAndCaptureOutput(Engine, Arguments, ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ExitCode, Output) then Exit;
  if LoadStringFromFile(ReportFile, Report) and (Length(Report) <= 131072) then
    Log('Runtime upgrade report: ' + String(Report));
  if ExitCode <> 0 then begin
    for I := 0 to GetArrayLength(Output.StdOut) - 1 do begin
      Line := Output.StdOut[I];
      if Line = 'Upgrade recovery: retry-after-restart' then
        Result := '旧版本和服务已恢复。Windows 要求重启以完成音频设备准备。请在维护时间手动重启，登录渲染用户后重新打开此安装程序。'
      else if Line = 'Upgrade recovery: restore-pending-restart' then
        Result := '旧版本的文件已恢复，服务仍待确认。请在维护时间手动重启，登录渲染用户后检查旧版服务和录音设备，再重新升级。';
    end;
    Exit;
  end;
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do begin
    Line := Output.StdOut[I];
    if Pos('Management URL: ', Line) = 1 then
      UpgradeControlURL := Copy(Line, Length('Management URL: ') + 1, Length(Line));
  end;
  if UpgradeControlURL = '' then Exit;
  PlatformSetupCompleted := True;
  Result := '';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if InvalidRegistration then
    Result := '发现不完整的既有部署记录。已保留当前文件和服务。'
  else if UpgradeMode then begin
    if not UpgradeAttempted then begin
      UpgradeAttempted := True;
      try
        UpgradeRunning := True;
        try
          UpgradeError := RunUpgrade;
        finally
          UpgradeRunning := False;
        end;
      except
        Log('Upgrade preparation failed: ' + GetExceptionMessage);
        UpgradeError := '无法准备升级。已保留当前文件和服务。';
      end;
    end;
    Result := UpgradeError;
  end
  else if DirExists(ExpandConstant('{app}')) or FileExists(ExpandConstant('{app}')) then
    Result := '程序目录已存在，请选择新的空位置。'
  else if DirExists(DataDirectory('')) or FileExists(DataDirectory('')) then
    Result := '数据目录已存在，不会覆盖现有配置和应用。'
  else if not DirExists(ExtractFileDir(DataDirectory(''))) then
    Result := '数据父目录不存在。'
  else if WizardSilent and (ExpandConstant('{param:ADMINFILE|}') <> '') and not FileExists(ExpandConstant('{param:ADMINFILE|}')) then
    Result := '/ADMINFILE 指定的管理员 JSON 文件不存在。';
end;

function NativeCommand(Arguments: String): Boolean;
var ExitCode, I: Integer; Output: TExecOutput; Line: String;
begin
  LastNativeError := '';
  Result := ExecAndCaptureOutput(ExpandConstant('{app}\orchestrator\orchestrator.exe'), Arguments,
    ExpandConstant('{app}\orchestrator'), SW_HIDE, ewWaitUntilTerminated, ExitCode, Output);
  Result := Result and (ExitCode = 0);
  if not Result then begin
    Log('Native setup command failed with exit code ' + IntToStr(ExitCode));
    { Surface bounded listener/readiness diagnostics only. Do not log general
      configuration output or credentials from native child programs. }
    for I := 0 to GetArrayLength(Output.StdErr) - 1 do begin
      Line := Output.StdErr[I];
      if (Length(Line) <= 1024) and
        (((Pos('platform initialization failed: ', Line) = 1) and
          (Pos(' listener ', Line) > 0) and (Pos(' unavailable;', Line) > 0)) or
         (Pos('service operation failed: platform not ready:', Line) = 1)) then begin
        LastNativeError := #13#10 + Line;
        Log(Line);
      end;
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var AdminFile, Arguments, ConfigFile, FailureReason: String;
begin
  if CurStep <> ssPostInstall then Exit;
  if UpgradeMode then begin
    WizardForm.FinishedLabel.Caption := '升级完成。服务已恢复，开机自动启动已核对。应用、账户、证书与观看链接继续使用。';
    Exit;
  end;
  AdminFile := ExpandConstant('{param:ADMINFILE|}');
  if not WizardSilent then begin
    AdminFile := ExpandConstant('{tmp}\administrator.json');
    if not SaveStringToFile(AdminFile, UTF8Encode('{"name":' + JSONString(AdminPage.Values[0]) +
      ',"password":' + JSONString(AdminPage.Values[1]) + '}'), False) then
      RaiseException('无法准备管理员配置。');
  end;
  try
    Arguments := 'init-platform --root ' + Quoted(ExpandConstant('{app}')) +
      ' --data-dir ' + Quoted(DataDirectory('')) +
      ' --control-port ' + Quoted(ExpandConstant('{param:CONTROLPORT|9000}')) +
      ' --gateway-port ' + Quoted(ExpandConstant('{param:GATEWAYPORT|8080}')) +
      ' --renderer-port ' + Quoted(ExpandConstant('{param:RENDERERPORT|47989}'));
#ifdef UsbAudioDriverRoot
    Arguments := Arguments + ' --usb-audio-vendor-id {#UsbAudioVendorId}' +
      ' --usb-audio-product-id {#UsbAudioProductId}';
  #ifdef UsbAudioSerialPrefix
    Arguments := Arguments + ' --usb-audio-serial-prefix ' + Quoted('{#UsbAudioSerialPrefix}');
  #endif
#endif
    if AdminFile <> '' then Arguments := Arguments + ' --admin-file ' + Quoted(AdminFile);
    if ExpandConstant('{param:SESSIONID|}') <> '' then
      Arguments := Arguments + ' --session-id ' + Quoted(ExpandConstant('{param:SESSIONID|}'));
    if ExpandConstant('{param:USERSID|}') <> '' then
      Arguments := Arguments + ' --user-sid ' + Quoted(ExpandConstant('{param:USERSID|}'));
    if not NativeCommand(Arguments) then RaiseException('平台初始化失败，未启动服务。请检查安装目录、数据目录、登录会话和组件版本。' + LastNativeError);
  finally
    if not WizardSilent then DeleteFile(AdminFile);
  end;
  ConfigFile := Quoted(AddBackslash(DataDirectory('')) + 'orchestrator.json');
#ifdef UsbAudioDriverRoot
  InstallBundledAudioDriver;
  PrepareBundledAudioDevice(ConfigFile);
#endif
  if not NativeCommand('service install --config ' + ConfigFile) then
    RaiseException('服务注册失败，配置已保留。');
#ifdef UsbAudioDriverRoot
  if AudioDriverRestartRequired then begin
    Log('Audio device preparation requires restart; automatic platform service retained for manual restart.');
    WizardForm.FinishedLabel.Caption := '安装已完成。新音频驱动需要手动重启电脑；重启后登录配置的 Windows 用户，再检查管理页面中的服务与音频设备。安装程序不会自动重启。';
    PlatformSetupCompleted := True;
    Exit;
  end;
#endif
  if not NativeCommand('service start --config ' + ConfigFile) then begin
    FailureReason := LastNativeError;
    if not NativeCommand('service remove --config ' + ConfigFile) then
      RaiseException('服务启动和清理均失败，请查看数据目录中的日志。');
    RaiseException('服务启动失败，已移除本次注册的服务，数据及日志已保留。' + FailureReason);
  end;
  PlatformSetupCompleted := True;
end;

function GetCustomSetupExitCode: Integer;
begin
  { ssPostInstall exceptions can otherwise finish silent setup with exit code 0. }
  Result := 1;
  if PlatformSetupCompleted then begin
    Result := 0;
    if AudioDriverRestartRequired then Result := 3010;
  end;
end;

function InitializeUninstall: Boolean;
var DataPath: String; ExitCode: Integer;
begin
  Result := False;
  if not RegQueryStringValue(HKLM, 'Software\StreamKit', 'DataDirectory', DataPath) then Exit;
  Result := Exec(ExpandConstant('{app}\orchestrator\orchestrator.exe'),
    'service remove --config ' + Quoted(AddBackslash(DataPath) + 'orchestrator.json'),
    ExpandConstant('{app}\orchestrator'), SW_HIDE, ewWaitUntilTerminated, ExitCode);
  Result := Result and (ExitCode = 0);
  if not Result then MsgBox('无法停止并移除对应服务，已取消卸载以保留运行文件。', mbError, MB_OK);
end;
