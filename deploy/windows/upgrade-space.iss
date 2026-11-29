function WindowsVolumePath(FileName, VolumePath: String; BufferLength: Cardinal): Boolean;
  external 'GetVolumePathNameW@kernel32.dll stdcall';
function WindowsVolumeName(VolumePath, VolumeName: String; BufferLength: Cardinal): Boolean;
  external 'GetVolumeNameForVolumeMountPointW@kernel32.dll stdcall';

function UpgradeVolumeName(Directory: String): String;
var MountPoint, VolumeName: String;
begin
  Result := '';
  SetLength(MountPoint, 32768);
  if not WindowsVolumePath(Directory, MountPoint, Length(MountPoint)) then Exit;
  SetLength(VolumeName, 64);
  if WindowsVolumeName(Copy(MountPoint, 1, Pos(#0, MountPoint) - 1), VolumeName, Length(VolumeName)) then
    Result := Copy(VolumeName, 1, Pos(#0, VolumeName) - 1);
end;

function RequireUpgradeSpace(Directory: String; RequiredBytes: Int64): String;
var FreeBytes, TotalBytes: Int64;
begin
  Result := '';
  if not GetSpaceOnDisk64(Directory, FreeBytes, TotalBytes) then
    Result := '无法检查升级目录的可用空间：' + Directory
  else if FreeBytes < RequiredBytes then
    Result := '升级空间不足。目录：' + Directory + #13#10 +
      '至少需要 ' + IntToStr((RequiredBytes + 1048575) div 1048576) + ' MiB，可用 ' +
      IntToStr(FreeBytes div 1048576) + ' MiB。';
end;

function CheckUpgradeSpace(TemporaryDirectory, ProgramDirectory: String; EngineBytes, PayloadBytes: Int64): String;
var TempVolume, ProgramVolume: String;
begin
  TempVolume := UpgradeVolumeName(TemporaryDirectory);
  ProgramVolume := UpgradeVolumeName(ProgramDirectory);
  { The installer extracts one payload, then the upgrade engine stages a second copy. }
  if (TempVolume <> '') and (CompareText(TempVolume, ProgramVolume) = 0) then begin
    { Keep each operand Int64 in Pascal Script before comparing free space. }
    Result := RequireUpgradeSpace(ProgramDirectory, EngineBytes + PayloadBytes + PayloadBytes);
    Exit;
  end;
  Result := RequireUpgradeSpace(TemporaryDirectory, EngineBytes + PayloadBytes);
  if Result = '' then Result := RequireUpgradeSpace(ProgramDirectory, PayloadBytes);
end;
