// Executes the production Inno exit-code and disk-space checks without installing a runtime.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
assert.equal(process.platform, 'win32');
assert.equal(process.argv.length, 4, 'Expected ISCC OUTPUT_DIRECTORY');
const compiler = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
assert.ok(!fs.existsSync(output), 'Use a new fixture directory');
const source = fs.readFileSync(path.join(__dirname, '../deploy/windows/stream-kit.iss'), 'utf8');
const handler = source.match(/^function GetCustomSetupExitCode: Integer;\r?\n[\s\S]*?^end;/m)?.[0];
assert.ok(handler, 'Production exit-code handler missing');
const storageChecks = fs.readFileSync(path.join(__dirname, '../deploy/windows/upgrade-space.iss'), 'utf8');
const verifyStorage = `
procedure VerifyUpgradeStorage;
var TempDir, SourceDir: String; FreeBytes, TotalBytes, PayloadBytes: Int64;
begin
  TempDir := ExpandConstant('{tmp}');
  SourceDir := ExpandConstant('{src}');
  if UpgradeVolumeName(TempDir) = '' then RaiseException('Temporary volume identity unavailable');
  if not GetSpaceOnDisk64(TempDir, FreeBytes, TotalBytes) then RaiseException('Cannot read temporary free space');
  PayloadBytes := FreeBytes - (FreeBytes div 4);
  if RequireUpgradeSpace(TempDir, PayloadBytes) <> '' then RaiseException('One copy should fit the temporary volume');
  if CheckUpgradeSpace(TempDir, TempDir, 0, PayloadBytes) = '' then
    RaiseException('The shared volume must accommodate both copies. Free: ' +
      IntToStr(FreeBytes) + '; one copy: ' + IntToStr(PayloadBytes));
  if CheckUpgradeSpace(TempDir, TempDir, 1, 1) <> '' then
    RaiseException('An upgrade of one byte per file must fit');
  if (UpgradeVolumeName(SourceDir) <> '') and
     (CompareText(UpgradeVolumeName(TempDir), UpgradeVolumeName(SourceDir)) <> 0) and
     (RequireUpgradeSpace(SourceDir, PayloadBytes) = '') then begin
    if CheckUpgradeSpace(TempDir, SourceDir, 0, PayloadBytes) <> '' then
      RaiseException('Distinct volumes must be checked separately');
  end;
end;
`;
fs.mkdirSync(output, {recursive: true});
const results = [];
for (const [name, code, statements, support = ''] of [
  ['failed', 1, "RaiseException('Fixture post-install failure');"],
  ['ready', 0, 'PlatformSetupCompleted := True;'],
  ['restart', 3010, 'AudioDriverRestartRequired := True; PlatformSetupCompleted := True;'],
  ['upgrade-storage', 0, 'VerifyUpgradeStorage; PlatformSetupCompleted := True;', storageChecks + verifyStorage],
]) {
  const script = `[Setup]
AppName=Stream Kit installer outcome fixture
AppVersion=1.0
DefaultDirName={tmp}\\StreamKitOutcomeFixture
CreateAppDir=no
Uninstallable=no
CreateUninstallRegKey=no
PrivilegesRequired=lowest
DisableWelcomePage=yes
DisableReadyPage=yes
CloseApplications=no
RestartApplications=no
OutputDir=${output}
OutputBaseFilename=${name}
[Code]
var PlatformSetupCompleted, AudioDriverRestartRequired: Boolean;
${support}
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    ${statements}
  end;
end;
${handler}
`;
  const file = path.join(output, name + '.iss');
  fs.writeFileSync(file, script);
  const built = cp.spawnSync(compiler, ['/Q', file], {encoding: 'utf8', windowsHide: true, timeout: 60000});
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const log = path.join(output, name + '.log');
  const run = cp.spawnSync(path.join(output, name + '.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/SP-', '/NORESTART', '/LOG=' + log], {encoding: 'utf8', windowsHide: true, timeout: 30000});
  results.push({name, expected: code, actual: run.status});
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify({passed: results.every(r => r.expected === r.actual), results}, null, 2));
  if (run.status !== code) {
    const details = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).slice(-24).join('\n') : '';
    assert.equal(run.status, code, [name, run.error?.message, run.stderr, details].filter(Boolean).join('\n'));
  }
}
console.log(JSON.stringify({passed: true, results}));
