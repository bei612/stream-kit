// Acceptance of a released installer on a disposable Windows machine.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const crypto=require('node:crypto'),assert=require('node:assert/strict');
const net=require('node:net');
const {isDeepStrictEqual}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {commandPath,ordinary}=require('./maintain-windows-runtime.cjs');
const {queryService,verifyServiceConfiguration}=require('./lib/windows-installer-service-observation.cjs');
const manifestFile=path.resolve(process.argv[2]||'');
const output=path.resolve(process.argv[3]||'');
const mode=process.argv[4];
const stage=mode==='--win11-stage',resume=mode==='--win11-resume';
const hostedWizard=mode==='--hosted-wizard';
assert.equal(process.platform,'win32');
assert.ok(process.argv.length===4||((stage||resume)&&process.argv.length===5)||(hostedWizard&&process.argv.length===6),
 'Expected installer manifest, result directory, and optional --win11-stage, --win11-resume or --hosted-wizard BASELINE_MANIFEST');
if(!stage&&!resume){
 assert.equal(process.env.GITHUB_ACTIONS,'true');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 assert.equal(process.env.RUNNER_OS,'Windows');
}
if(resume)ordinary(output);
else assert.ok(!fs.existsSync(output),'Result directory must be new');
const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
assert.equal(manifest.payload_profile,'runtime');
assert.ok(manifest.audio_driver?.kernel_signature_verified && manifest.audio_driver.identity);
assert.match(manifest.commit,/^[a-f0-9]{40}$/);
assert.equal(path.basename(manifest.file.name),manifest.file.name);
const installer=path.join(path.dirname(manifestFile),manifest.file.name);
function hash(file){
 const digest=crypto.createHash('sha256'),buffer=Buffer.allocUnsafe(1<<20),handle=fs.openSync(file,'r');
 try{
  let count;
  while((count=fs.readSync(handle,buffer))>0)digest.update(buffer.subarray(0,count));
  return digest.digest('hex');
 }finally{fs.closeSync(handle)}
}
assert.equal(hash(installer),manifest.file.sha256,'Installer must match its manifest');
const ps=(script,input,timeout=30000)=>cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
  {input:input===undefined?undefined:JSON.stringify(input),encoding:'utf8',windowsHide:true,timeout});
assert.equal(ps('[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)').trim(),'True','Run the single installer acceptance helper elevated');
const service=()=>JSON.parse(ps(String.raw`
$ErrorActionPreference='Stop'
$s=Get-CimInstance Win32_Service -Filter "Name='StreamKitOrchestrator'"
if(!$s){'null';return}
$policy=Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\StreamKitOrchestrator'
$s | Select-Object Name,State,StartMode,StartName,ProcessId,PathName,@{Name='DelayedAutoStart';Expression={[bool]$policy.DelayedAutoStart}} | ConvertTo-Json -Compress`));
const windowsBoot=(stage||resume)&&JSON.parse(ps(String.raw`
$ErrorActionPreference='Stop';$os=Get-CimInstance Win32_OperatingSystem
@{boot_utc=$os.LastBootUpTime.ToUniversalTime().ToString('o');build=[int]$os.BuildNumber;product_type=[int]$os.ProductType;architecture=[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()} | ConvertTo-Json -Compress`));
if(windowsBoot){
 assert.equal(windowsBoot.product_type,1,'Reboot acceptance requires a Windows client OS');
 assert.ok(windowsBoot.build>=22000 && windowsBoot.architecture==='X64','Expected Windows 11 x64');
 assert.ok(Number.isFinite(Date.parse(windowsBoot.boot_utc)),'Windows did not report its OS boot time');
}
const defaults=()=>JSON.parse(ps(`$ErrorActionPreference='Stop';$m=[Windows.Media.Devices.MediaDevice,Windows.Media.Devices,ContentType=WindowsRuntime];$r=[Windows.Media.Devices.AudioDeviceRole,Windows.Media.Devices,ContentType=WindowsRuntime];@{render=$m::GetDefaultAudioRenderId($r::Default);capture=$m::GetDefaultAudioCaptureId($r::Default);communication_render=$m::GetDefaultAudioRenderId($r::Communications);communication_capture=$m::GetDefaultAudioCaptureId($r::Communications)}|ConvertTo-Json -Compress`));
// Keep the array through -InputObject on Windows PowerShell 5.1.
const controllerInventory=()=>JSON.parse(ps(String.raw`ConvertTo-Json -InputObject @(Get-CimInstance Win32_PnPEntity | Where-Object {$_.HardwareID -contains 'ROOT\USBIP_WIN2\UDE'} | Select-Object PNPDeviceID,ConfigManagerErrorCode) -Compress`));
const resultFile=path.join(output,'result.json');
const checkpointBytes=resume?fs.readFileSync(ordinary(resultFile)):null;
const checkpoint=checkpointBytes?JSON.parse(checkpointBytes.toString('utf8')):null;
const baselineResume=checkpoint?.phase==='awaiting_baseline_reboot';
const prefix='StreamKit-Audio-Acceptance-'+manifest.commit.slice(0,8)+'-';
const name=resume?path.basename(checkpoint.program):prefix+crypto.randomBytes(3).toString('hex');
const program=path.join(process.env.ProgramFiles,name),data=path.join(process.env.ProgramData,name);
const executablePaths={orchestrator:'orchestrator/orchestrator.exe',sunshine:'sunshine/sunshine.exe',web_server:'media-gateway/web-server.exe'};
const orchestrator=path.join(program,executablePaths.orchestrator);
const config=path.join(data,'orchestrator.json');
const expectedServicePath=`${commandPath(orchestrator)} --config ${commandPath(config)}`;
function installedService(){
 const current=service();
 assert.equal(current?.PathName?.toLowerCase(),expectedServicePath.toLowerCase(),'SCM service does not belong to this installation');
 assert.equal(current.StartMode,'Auto');assert.equal(current.StartName,'LocalSystem');
 assert.equal(current.DelayedAutoStart,false,'SCM service startup must not be delayed');
 return current;
}
function verifyUninstallerServiceOwnership(){
 const registration=queryService('qc');
 if(registration!==null)verifyServiceConfiguration(registration,expectedServicePath);
}
function verifyInstalledManifest(expected=manifest){
 ordinary(program);ordinary(data);ordinary(orchestrator);ordinary(config);
 const bytes=fs.readFileSync(ordinary(path.join(program,'platform-manifest.json')));
 assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),expected.payload_manifest_sha256);
 const payload=JSON.parse(bytes);
 assert.equal(payload.commit,expected.commit);
 for(const relative of Object.values(executablePaths)){
  const entry=payload.files.find(item=>item.path===relative);
  assert.ok(entry,`Missing installed executable inventory for ${relative}`);
  const file=ordinary(path.join(program,relative)),stat=fs.statSync(file);
  assert.ok(stat.isFile()&&stat.size===entry.bytes&&hash(file)===entry.sha256,`Installed executable does not match ${relative}`);
 }
}
if(resume){
 assert.match(name,new RegExp(`^${prefix}[a-f0-9]{6}$`));
 assert.equal(checkpoint.program,program);assert.equal(checkpoint.data,data);
 assert.ok(baselineResume||checkpoint.phase==='awaiting_reboot');assert.equal(checkpoint.passed,false);
 assert.equal(checkpoint.commit,manifest.commit);assert.equal(checkpoint.installer_source_commit,manifest.installer_source_commit);
 assert.equal(checkpoint.installer_sha256,manifest.file.sha256);
 const pending=baselineResume?checkpoint.installer_upgrade.baseline_reboot:checkpoint;
 if(baselineResume)assert.equal(checkpoint.installer_upgrade.baseline_exit,3010);
 else assert.ok([0,3010].includes(checkpoint.install_exit),'The installer did not reach its staged state');
 assert.ok(Date.parse(windowsBoot.boot_utc)>Date.parse(pending.pre_reboot.boot_utc) &&
  Date.parse(windowsBoot.boot_utc)>Date.parse(pending.awaiting_reboot_at),'The OS has not rebooted since staging');
 if(!baselineResume)verifyInstalledManifest();
 installedService();
}else{
 assert.equal(service(),null,'An existing SCM deployment must not be changed');
 assert.ok(!fs.existsSync(program)&&!fs.existsSync(data),'Install destinations must be new');
 fs.mkdirSync(output,{recursive:true});
}
const result=checkpoint||{passed:false,scope:'One private unified installer with its configured virtual audio device; native PCM, service lifecycle and reuse checks. No browser, human speech or public release claim.',commit:manifest.commit,installer_source_commit:manifest.installer_source_commit,installer_sha256:manifest.file.sha256,identity:manifest.audio_driver.identity,program,data,started_at:new Date().toISOString()};
if(checkpointBytes){
 const digest=crypto.createHash('sha256').update(checkpointBytes).digest('hex');
 if(baselineResume)result.installer_upgrade.baseline_reboot.checkpoint_sha256=digest;
 else result.checkpoint_sha256=digest;
}
function save(){
 const next=resultFile+'.next';
 // The guest can reboot as soon as staging is reported. Persist the bytes
 // before publishing the checkpoint name to the next acceptance process.
 fs.writeFileSync(next,JSON.stringify(result,null,2)+'\n',{flush:true});
 fs.renameSync(next,resultFile);
}
const execute=(file,args)=>cp.spawnSync(file,args,{windowsHide:true,encoding:'utf8',timeout:240000});
// Bounded, read-only evidence for native restart requests. Diagnostic failures
// never replace the installer result or turn an unexecuted PCM check into a pass.
const diagnosticLimit=4*1024*1024;
const setupApiLog=process.env.SystemRoot?path.join(process.env.SystemRoot,'INF','setupapi.dev.log'):undefined;
let setupApiBaseline,postInstallDiagnostics=false;
function diagnosticFailure(label,error){
 (result.diagnostic_errors??=[]).push({stage:label,message:String(error.message||error).slice(0,2048)});
}
function captureDeviceState(label){
 try{
  const snapshot=JSON.parse(ps(String.raw`
$ErrorActionPreference='Stop';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json
$r=@{recorded_at=[DateTime]::UtcNow.ToString('o')}
try{
 $match='USB\VID_{0:X4}&PID_{1:X4}*' -f [int]$v.vendor_id,[int]$v.product_id
 $all=@(Get-CimInstance Win32_PnPEntity)
 $owned=@($all|Where-Object {($_.HardwareID -contains 'ROOT\USBIP_WIN2\UDE') -or ($_.PNPDeviceID -like $match)})
 $r.devices_total=$owned.Count;$r.devices_truncated=$owned.Count -gt 32
 $r.devices=@($owned|Select-Object -First 32|ForEach-Object {
  $d=@{id=$_.PNPDeviceID;name=$_.Name;service=$_.Service;status=$_.Status;problem_code=$_.ConfigManagerErrorCode;hardware_ids=@($_.HardwareID|Select-Object -First 8)}
  try{$d.properties=@(Get-PnpDeviceProperty -InstanceId $_.PNPDeviceID -KeyName 'DEVPKEY_Device_DevNodeStatus','DEVPKEY_Device_ProblemCode','DEVPKEY_Device_Parent','DEVPKEY_Device_DriverInfPath' -ErrorAction Stop|Select-Object KeyName,Data)}catch{$d.properties_error=$_.Exception.Message.Substring(0,[Math]::Min(512,$_.Exception.Message.Length))}
  $d
 })
 $audio=@($all|Where-Object {$_.PNPClass -in @('MEDIA','AudioEndpoint')})
 $r.audio_total=$audio.Count;$r.audio_truncated=$audio.Count -gt 128
 $r.audio=@($audio|Select-Object -First 128 PNPDeviceID,Name,Service,Status,ConfigManagerErrorCode)
}catch{$r.devices_error=$_.Exception.Message.Substring(0,[Math]::Min(512,$_.Exception.Message.Length))}
try{$r.services=@(Get-CimInstance Win32_Service -Filter "Name='AudioEndpointBuilder' OR Name='Audiosrv' OR Name='StreamKitOrchestrator'"|Select-Object Name,State,StartMode)}catch{$r.services_error=$_.Exception.Message.Substring(0,[Math]::Min(512,$_.Exception.Message.Length))}
try{
 $rename=Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -ErrorAction Stop
 $r.pending_reboot=@{component_servicing=(Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending');windows_update=(Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired');file_rename=([bool]$rename.PendingFileRenameOperations -or [bool]$rename.PendingFileRenameOperations2)}
}catch{$r.pending_reboot_error=$_.Exception.Message.Substring(0,[Math]::Min(512,$_.Exception.Message.Length))}
$r|ConvertTo-Json -Depth 7 -Compress`,result.identity));
  const body=JSON.stringify(snapshot,null,2)+'\n';
  assert.ok(Buffer.byteLength(body)<=diagnosticLimit,'Device diagnostics exceed their size limit');
  const file=`devices-${label}.json`;fs.writeFileSync(path.join(output,file),body);
  (result.diagnostics??={})[label]=file;
 }catch(error){diagnosticFailure(label,error)}
}
function beginSetupApiEvidence(){
 try{const s=fs.statSync(setupApiLog);setupApiBaseline={size:s.size,ino:s.ino,birthtime:s.birthtimeMs}}
 catch(error){if(error.code==='ENOENT')setupApiBaseline={size:0,missing:true};else diagnosticFailure('setupapi_before',error)}
}
function captureSetupApiEvidence(){
 let fd;
 try{
  assert.ok(setupApiBaseline,'SetupAPI baseline unavailable; refusing to copy unrelated historical logs');
  fd=fs.openSync(setupApiLog,'r');const s=fs.fstatSync(fd);
  const replaced=!setupApiBaseline.missing&&(s.ino!==setupApiBaseline.ino||s.birthtimeMs!==setupApiBaseline.birthtime||s.size<setupApiBaseline.size);
  const baseline=replaced?0:setupApiBaseline.size;
  const start=Math.max(baseline,s.size-diagnosticLimit),bytes=Buffer.alloc(s.size-start);
  let read=0;while(read<bytes.length){const count=fs.readSync(fd,bytes,read,bytes.length-read,start+read);if(count===0)break;read+=count}
  const file='setupapi-install-delta.log';fs.writeFileSync(path.join(output,file),bytes.subarray(0,read));
  (result.diagnostics??={}).setupapi={file,baseline_bytes:setupApiBaseline.size,observed_bytes:s.size,start_offset:start,captured_bytes:read,truncated:start>baseline,log_replaced_or_truncated:replaced,baseline_missing:!!setupApiBaseline.missing};
 }catch(error){diagnosticFailure('setupapi_after',error)}
 finally{if(fd!==undefined)try{fs.closeSync(fd)}catch(error){diagnosticFailure('setupapi_close',error)}}
}
function capturePostInstallDiagnostics(){
 if(postInstallDiagnostics)return;
 postInstallDiagnostics=true;
 captureDeviceState('after-install');captureSetupApiEvidence();
}
// Installing the first input can supply a previously absent recording default.
// Preserve every pre-existing input default and both output roles.
const audioRoles = ['render', 'communication_render', 'capture', 'communication_capture'];
const defaultsPreserved=(before,after)=>audioRoles.every(key=>((key==='capture'||key==='communication_capture')&&!before[key])||before[key]===after[key]);

function observeAudioDefaults(property) {
 try { result[property] = defaults(); }
 catch (error) { diagnosticFailure(property, error); }
}

function endpointIdentity(value) {
 // WinRT wraps the Core Audio endpoint ID in a device interface path.
 return value?.match(/\{0\.0\.[01]\.00000000\}\.\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}/i)?.[0].toLowerCase();
}

function audioDefaultObservations() {
 const observations = {};
 for (const [label, devices] of Object.entries({
  before_install: result.defaults_before, after_install: result.defaults_after_install,
  at_resume: result.defaults_at_resume, during: result.defaults_during,
  after_gateway_restart: result.defaults_after_restart, after_service_restart: result.defaults_after_service_restart,
  after_uninstall: result.defaults_after,
 })) {
  if (!devices) continue;
  observations[label] = {};
  for (const role of audioRoles) {
   const direction = role.endsWith('capture') ? 'capture' : 'render';
   const actual = endpointIdentity(devices[role]);
   const owned = endpointIdentity(result.endpoints?.[`${direction}_device_id`]);
   observations[label][role] = {
    present: Boolean(devices[role]),
    same_as_before_install: devices[role] === result.defaults_before?.[role],
    matches_product_endpoint: actual && owned ? actual === owned : null,
   };
  }
 }
 return observations;
}
let installed=resume,keepForBoot=false,token;
const control='http://127.0.0.1:19000';
async function request(route,method='GET',body){
 const response=await fetch(control+'/api/v1'+route,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)});
 if(response.status!==200)throw Object.assign(Error(`Control ${method} ${route}: ${response.status}`),{status:response.status});
 return (await response.json()).data;
}
async function observeNativePcm(pair) {
 const errorObserved=Number.isSafeInteger(pair.first_error_after_frames);
 let lines;
 try{
  // The next lifecycle step restarts the gateway and replaces its log buffer.
  lines=await request('/components/web_server/logs?lines=100');
 }catch{return errorObserved?{captureErrorKind:'unavailable'}:{}}
 if(!Array.isArray(lines))return errorObserved?{captureErrorKind:'unavailable'}:{};
 const entries=lines.filter(line=>typeof line==='string');
 let captureErrorKind;
 if(errorObserved){
  const message=entries.findLast(line=>/^\[STDERR\] capture error: /.test(line));
  captureErrorKind=message?'other_capture_error':'not_found';
  if(message==='[STDERR] capture error: A buffer underrun or overrun occurred.')captureErrorKind='xrun';
 }
 const pattern=/^\[STDERR\] audio-pair: playback pacing overruns=(\d+) max_lateness_us=(\d+) time_limit_reached=(true|false)$/;
 const matches=entries.findLast(line=>pattern.test(line))?.match(pattern);
 const playbackPacing=matches&&{overruns:Number(matches[1]),maximum_lateness_us:Number(matches[2]),time_limit_reached:matches[3]==='true'};
 return {captureErrorKind,playbackPacing};
}
const componentKeys=['sunshine','web_server'];
const silentSetup = ['/VERYSILENT','/SUPPRESSMSGBOXES','/SP-','/NORESTART'];
const installLocation = ['/DIR='+program,'/DATADIR='+data,'/CONTROLPORT=19000','/GATEWAYPORT=18080','/RENDERERPORT=48989'];
const digestText = text => crypto.createHash('sha256').update(text).digest('hex');

async function verifySetupRollback() {
 const temporary=fs.mkdtempSync(path.join(output,'rollback-setup-'));
 const log=path.join(output,'upgrade-rollback.log');
 const child=cp.spawn(installer,[...silentSetup,'/LOG='+log],{
  env:{...process.env,TMP:temporary,TEMP:temporary},windowsHide:true,stdio:'ignore',
 });
 let exit;
 const done=new Promise((resolve,reject)=>{
  child.once('error',reject);
  child.once('exit',code=>{exit=code;resolve(code);});
 });
 done.catch(()=>{});
 const deadline=Date.now()+180000;
 let listener, observationError, rollbackObserved=false;
 try {
  // Claim the actual management port after the original service releases it.
  // The updater and the rollback execute from the unmodified setup binary.
  while (exit===undefined && Date.now()<deadline && !listener) {
   const attempt=net.createServer(socket=>socket.destroy());
   listener=await new Promise((resolve,reject)=>{
    attempt.once('error',error=>error.code==='EADDRINUSE'?resolve(null):reject(error));
    attempt.listen({host:'127.0.0.1',port:19000,exclusive:true},()=>resolve(attempt));
   });
   if(!listener)await delay(40);
  }
  assert.ok(listener,exit===undefined?'The original management listener did not release its port before the deadline':
   `Upgrade setup exited with code ${exit} before the original management listener released its port`);
  while (exit===undefined && Date.now()<deadline && !rollbackObserved) {
   for (const dir of fs.readdirSync(temporary,{withFileTypes:true}).filter(entry=>entry.isDirectory()).slice(0,32)) {
    try {
     const current=JSON.parse(fs.readFileSync(path.join(temporary,dir.name,'upgrade-result.json'),'utf8'));
     if (current.step==='rolling_back') { rollbackObserved=true;break; }
    } catch(error) {
     if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;
    }
   }
   if (!rollbackObserved) await delay(60);
  }
 } catch(error) {
  observationError=error;
 } finally {
  if(listener) await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
 }
 const timer=AbortSignal.timeout(150000);
 const code=await Promise.race([done,new Promise((_,reject)=>timer.addEventListener('abort',()=>{
  child.kill();reject(Error('Setup did not finish its rollback'));
 },{once:true}))]);
 if (observationError) throw observationError;
 assert.ok(rollbackObserved&&Number.isInteger(code)&&code!==0,'Setup must report failure after executing rollback');
 const text=fs.readFileSync(log,'utf8');
 assert.match(text,/"rollback": true/);
 assert.match(text,/"failed_step": "starting_service"/);
 return {install_exit:code,real_listener_conflict:true,rollback_restored_runtime:true};
}

async function upgradeInstalledProduct(baselineFile) {
 const baseline=JSON.parse(fs.readFileSync(baselineFile,'utf8'));
 assert.match(baseline.commit,/^[a-f0-9]{40}$/);
 assert.notEqual(baseline.commit,manifest.commit);
 assert.equal(path.basename(baseline.file.name),baseline.file.name);
 assert.equal(baseline.installer_source_commit,baseline.commit);
 const setup=path.join(path.dirname(baselineFile),baseline.file.name);
 assert.equal(hash(setup),baseline.file.sha256);
 if(!baselineResume){
  result.installer_upgrade={baseline_commit:baseline.commit,
   baseline_installer_sha256:baseline.file.sha256,target_installer_sha256:manifest.file.sha256};
  const initial=execute(setup,[...silentSetup,...installLocation,'/LOG='+path.join(output,'install-baseline.log')]);
  installed=fs.existsSync(path.join(program,'unins000.exe'));
  result.installer_upgrade.baseline_exit=initial.status;
  assert.ok([0,3010].includes(initial.status),'Original installer must finish before testing an in-place upgrade');
 }
 const evidence=result.installer_upgrade;
 assert.equal(evidence.baseline_commit,baseline.commit);
 assert.equal(evidence.baseline_installer_sha256,baseline.file.sha256);
 verifyInstalledManifest(baseline);
 if(evidence.baseline_exit===3010&&!baselineResume){
  if(hostedWizard)throw Error('The original installer requires a reboot outside the hosted runner lifecycle');
  assert.ok(installed,'Original installer did not register its uninstaller');
  capturePostInstallDiagnostics();
  evidence.baseline_reboot={pre_reboot:{...windowsBoot,service:installedService()},awaiting_reboot_at:new Date().toISOString()};
  result.phase='awaiting_baseline_reboot';
  save();keepForBoot=true;
  return null;
 }
 const baselineHealth=await waitForInstalledHealth(baseline.commit);
 if(baselineResume)evidence.baseline_reboot.post_reboot={...windowsBoot,...bootProcesses(baselineHealth)};
 const oldConfig=hash(config);
 const installedConfig=JSON.parse(fs.readFileSync(config,'utf8'));
 token=(await request('/login','POST',{username:installedConfig.server.username,password:installedConfig.server.password})).token;
 assert.ok(token);
 const example=ordinary(path.join(path.dirname(baselineFile),'checkerboard.exe'));
 const application=await request('/apps/local','POST',{name:'Installer upgrade Example',exe_path:example,working_dir:path.dirname(example),capture_mode:'application'});
 evidence.app_id=application.id;
 const route='/apps/'+application.id+'/watch-link';
 const previousWatch=await request(route,'POST');
 assert.ok(previousWatch.enabled && /^\/watch#key=[A-Za-z0-9_-]+$/.test(previousWatch.path));
 evidence.watch_sha256=digestText(previousWatch.path);
 evidence.rollback=await verifySetupRollback();
 assert.equal((await request('/health')).commit,baseline.commit,'Rollback did not restore the original runtime');
 assert.equal(hash(config),oldConfig,'Rollback changed the original configuration');
 const restoredWatch=await request(route);
 assert.ok(restoredWatch.enabled&&digestText(restoredWatch.path)===evidence.watch_sha256,'Rollback changed the original viewing link');
 evidence.rollback.original_state_preserved=true;
 // Prove the installer actively repairs the automatic startup policy.
 ps("$ErrorActionPreference='Stop';Set-Service -Name StreamKitOrchestrator -StartupType Manual");
 assert.equal(service().StartMode,'Manual');
 evidence.baseline_start_mode='Manual';
 save();
 const setupLog=path.join(output,'upgrade.log');
 let installation;
 if (hostedWizard||process.env.STREAM_KIT_TEST_UPGRADE_WIZARD==='1') {
  assert.ok(hostedWizard||stage||baselineResume,'The GUI upgrade requires an isolated acceptance machine');
  const wizardScript=hostedWizard?path.resolve('.github/fixtures/windows11/setup-wizard.ps1'):path.join(__dirname,'setup-wizard.ps1');
  const gui=cp.spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',wizardScript,
   '-Installer',installer,'-SetupLog',setupLog,...(hostedWizard?['-HostedRunner']:[])],
   {encoding:'utf8',windowsHide:true,timeout:280000,maxBuffer:32*1024});
  const steps=gui.stdout?.trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line))??[];
  const observation=Object.assign({},...steps);
  evidence.wizard={upgrade_button_invoked:observation.upgrade_button_invoked===true,
   finish_button_invoked:observation.finish_button_invoked===true,preparation_rejected:observation.preparation_rejected===true};
  if(gui.error)throw gui.error;
  assert.equal(gui.status,0,`Upgrade wizard automation failed: ${gui.stderr.trim().slice(0,1600)}`);
  assert.ok(evidence.wizard.upgrade_button_invoked&&evidence.wizard.finish_button_invoked&&!evidence.wizard.preparation_rejected,
   'Upgrade wizard did not complete both actions');
  installation={status:observation.install_exit};
 } else {
  installation=execute(installer,[...silentSetup,'/LOG='+setupLog]);
 }
 evidence.upgrade_exit=installation.status;
 assert.equal(installation.status,0,'The target setup executable failed to upgrade the existing installation');
 if(hostedWizard)verifyInstalledManifest();
 const health=await waitForInstalledHealth();
 assert.equal(health.commit,manifest.commit);
 assert.equal(hash(config),oldConfig,'The upgraded installer altered the existing deployment configuration');
 const currentWatch=await request(route);
 assert.ok(currentWatch.enabled && digestText(currentWatch.path)===evidence.watch_sha256,'The upgraded installer changed the original viewing link');
 assert.equal((await request('/apps/'+application.id)).id,application.id);
 evidence.configuration_preserved=true;
 evidence.application_and_watch_preserved=true;
 evidence.startup_policy_repaired=installedService().StartMode==='Auto';
 assert.ok(evidence.startup_policy_repaired);
 return installation;
}

async function waitForInstalledHealth(commit=manifest.commit){
 const deadline=Date.now()+90000;
 let lastHealth,lastError;
 while(Date.now()<deadline){
  const health=await request('/health').catch(error=>{lastError=error.status??error.cause?.code??error.name;return null});
  if(health)lastHealth=health;
  if(health?.commit===commit&&componentKeys.every(key=>health.components?.[key]?.status==='running'))return health;
  await delay(200);
 }
 const scm=service();
 result.runtime_startup_failure={listener_observed:!!lastHealth,last_error:lastError,
  service:scm&&{state:scm.State,pid:scm.ProcessId},source_commit:lastHealth?.commit,
  components:Object.fromEntries(componentKeys.map(key=>{
    const component=lastHealth?.components?.[key];
    return [key,{type:component?.status,pid:component?.pid}];
  }))};
 throw Error('SCM service did not recover both native components');
}
function bootProcesses(health){
 const controller=installedService();
 assert.equal(controller.State,'Running');
 const expected=[
  {role:'orchestrator',pid:controller.ProcessId,exe:orchestrator},
  ...componentKeys.map(role=>({role,pid:health.components[role].pid,exe:path.join(program,executablePaths[role])})),
 ];
 assert.ok(expected.every(item=>Number.isSafeInteger(item.pid)&&item.pid>0),'Missing live component PID');
 assert.equal(new Set(expected.map(item=>item.pid)).size,expected.length,'Duplicate runtime PIDs');
 const processes=JSON.parse(ps(String.raw`
$ErrorActionPreference='Stop';$expected=[Console]::In.ReadToEnd()|ConvertFrom-Json
$processes=@(foreach($item in $expected){
 $p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[uint32]$item.pid)
 if(!$p -or ![String]::Equals($p.ExecutablePath,$item.exe,[StringComparison]::OrdinalIgnoreCase)){throw ('Unexpected runtime executable for '+$item.role)}
 @{role=$item.role;pid=$p.ProcessId;session=$p.SessionId;created_utc=$p.CreationDate.ToUniversalTime().ToString('o')}
})
ConvertTo-Json -InputObject $processes -Compress`,expected));
 assert.equal(processes.length,expected.length);
 assert.equal(processes[0].session,0,'Controller did not start in the SCM session');
 assert.ok(processes[1].session>0&&processes[1].session===processes[2].session,'Native components are not in the same interactive session');
 for(const [index,process] of processes.entries()){
  assert.equal(process.role,expected[index].role);assert.equal(process.pid,expected[index].pid);
  assert.ok(Date.parse(process.created_utc)>=Date.parse(windowsBoot.boot_utc),'Process creation predates this Windows boot');
 }
 assert.equal(installedService().ProcessId,controller.ProcessId,'SCM process changed during boot observation');
 return {service:controller,processes};
}
async function endpoints(){
 for(let attempt=0;attempt<100;attempt++){
  let inventory;
  try{inventory=await request('/audio-devices')}
  catch(error){if(![502,503].includes(error.status))throw error;await delay(100);continue}
  const devices=inventory.devices.filter(d=>d.name.includes('Stream Kit Virtual Audio'));
  const render=devices.filter(d=>d.output),capture=devices.filter(d=>d.input);
  assert.ok(render.length<=1&&capture.length<=1,'Ambiguous existing Stream Kit audio endpoints');
  if(render.length===1&&capture.length===1)return {render_device_id:render[0].id,capture_device_id:capture[0].id};
  await delay(100);
 }
 throw Error('Installed gateway did not expose its virtual endpoint pair');
}
(async()=>{
 try{
  if(!resume||baselineResume){
   if(!resume){
    result.defaults_before=defaults();result.controllers_before=controllerInventory();save();
    captureDeviceState('before-install');
   }
   beginSetupApiEvidence();
   const baselineFile=path.resolve(hostedWizard?process.argv[5]:'upgrade-baseline/installer-manifest.json');
   const installation=hostedWizard||baselineResume||(stage&&fs.existsSync(baselineFile))
    ? await upgradeInstalledProduct(baselineFile)
    : execute(installer,[...silentSetup,...installLocation,'/LOG='+path.join(output,'install.log')]);
   if(installation===null)return;
   result.install_exit=installation.status;
   installed=fs.existsSync(path.join(program,'unins000.exe'));
   if (installed) observeAudioDefaults('defaults_after_install');
   capturePostInstallDiagnostics();
   if(stage||baselineResume){
    assert.ok([0,3010].includes(installation.status),'Installer did not return success or a reboot requirement');
    ordinary(path.join(program,'unins000.exe'));
    verifyInstalledManifest();
    result.pre_reboot={...windowsBoot,service:installedService()};
    result.awaiting_reboot_at=new Date().toISOString();
    result.phase='awaiting_reboot';
    save();keepForBoot=true;
    console.log('Windows 11 installer staged. Reboot the acceptance machine, sign in to the render desktop and run --win11-resume.');
    return;
   }
   if(installation.status===3010){
    // Hosted runners cannot reboot and resume. Preserve an auditable restart boundary.
    ordinary(path.join(program,'unins000.exe'));
    verifyInstalledManifest();
    installedService();
    result.reboot_required=true;
    throw Error('The signed audio device requires a Windows restart');
   }
   assert.equal(installation.status,0,'Installer did not complete without reboot');
  }
  const cfg=JSON.parse(fs.readFileSync(config,'utf8'));
  for(const key of componentKeys)assert.equal(cfg.components[key].auto_start,true,`${key} must start with the installed controller`);
  assert.equal(cfg.server.bind_address,'127.0.0.1:19000');
  const gateway=JSON.parse(fs.readFileSync(path.join(data,'gateway/config.json'),'utf8'));
  assert.equal(gateway.virtual_audio.vendor_id,result.identity.vendor_id);
  assert.equal(gateway.virtual_audio.product_id,result.identity.product_id);
  const prefix=result.identity.serial_prefix||'';
  assert.ok(gateway.virtual_audio.serial.startsWith(prefix));
  assert.match(gateway.virtual_audio.serial.slice(prefix.length),/^[A-Za-z0-9]{15}$/);
  result.virtual_audio_serial=gateway.virtual_audio.serial;
  if (resume) observeAudioDefaults('defaults_at_resume');
  const health=resume?await waitForInstalledHealth():await request('/health');assert.equal(health.commit,manifest.commit);
  for(const key of componentKeys)assert.equal(health.components[key].status,'running');
  if(resume){
   result.post_reboot={...windowsBoot,observed_at:new Date().toISOString(),...bootProcesses(health)};
   captureDeviceState('after-reboot');save();
  }
  const login=await request('/login','POST',{username:cfg.server.username,password:cfg.server.password});token=login.token;
  assert.ok(token);result.admin_login=true;result.service=installedService();
  if (resume && result.installer_upgrade) {
   const upgrade=result.installer_upgrade;
   const original=await request('/apps/'+upgrade.app_id+'/watch-link');
   assert.ok(original.enabled && digestText(original.path)===upgrade.watch_sha256,'The original watch link was not preserved after reboot');
   upgrade.watch_preserved_after_reboot=true;
  }
  result.endpoints=await endpoints();
  result.pair=await request('/audio-devices/check-pair','POST',result.endpoints);
  const diagnostics=await observeNativePcm(result.pair);
  result.pcm_capture_error_kind=diagnostics.captureErrorKind;
  result.pcm_playback_pacing=diagnostics.playbackPacing;
  if(!resume)assert.equal(result.pair.passed,true,'Installed native pair failed PCM verification');
  // Retain a failed invariant without aborting unrelated owned lifecycle checks.
  // This never upgrades a default-selection failure to an overall pass.
  result.defaults_during=defaults();
  result.defaults_preserved=defaultsPreserved(result.defaults_before,result.defaults_during);
  const state=await request('/components/web_server');
  // Retain the exact owned process handle before asking its manager to stop it.
  // The token is passed through stdin, never through a command line or log.
  const stopped=JSON.parse(ps(`$ErrorActionPreference='Stop';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=[Diagnostics.Process]::GetProcessById($v.pid);try{$null=$p.Handle;if(-not [String]::Equals($p.MainModule.FileName,$v.exe,[StringComparison]::OrdinalIgnoreCase)){throw 'Gateway process ownership mismatch'};$null=Invoke-RestMethod -Uri ($v.control+'/api/v1/components/web_server/stop') -Method Post -Headers @{Authorization=('Bearer '+$v.token)} -TimeoutSec 15;if(-not $p.WaitForExit(8000)){throw 'Gateway did not exit'};@{pid=$p.Id;exit_code=$p.ExitCode}|ConvertTo-Json -Compress}finally{$p.Dispose()}`,
    {pid:state.pid,exe:path.join(program,'media-gateway/web-server.exe'),control,token}));
  result.gateway_stop=stopped;assert.equal(stopped.exit_code,0,'Gateway required forced termination');
  await request('/components/web_server/start','POST');
  assert.deepEqual(await endpoints(),result.endpoints,'Persistent install identity changed across gateway restart');
  result.gateway_restarted=true;
  result.controllers_after=controllerInventory();
  if(result.controllers_before.length)assert.deepEqual(result.controllers_after,result.controllers_before,'Existing controller was replaced');
  result.defaults_after_restart=defaults();
  assert.ok(result.defaults_preserved&&defaultsPreserved(result.defaults_before,result.defaults_after_restart),'Installation or gateway restart changed Windows default audio endpoints');
  // Only the verified disposable Win11 guest injects unexpected termination.
  // Other acceptance paths exercise an orderly service restart.
  const previousServicePID=result.service.ProcessId;
  const injectCrash=resume&&process.env.STREAM_KIT_WIN11_DISPOSABLE_GUEST==='1';
  if(injectCrash){
   verifyInstalledManifest();
   assert.equal(installedService().ProcessId,previousServicePID);
   ps(String.raw`
$ErrorActionPreference='Stop';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json
$p=[Diagnostics.Process]::GetProcessById($v.pid)
try {
 $null=$p.Handle
 if($p.SessionId -ne 0 -or ![String]::Equals($p.MainModule.FileName,$v.exe,[StringComparison]::OrdinalIgnoreCase)){
  throw 'Crash fixture process ownership mismatch'
 }
 $p.Kill()
 if(!$p.WaitForExit(10000)){throw 'Crash fixture process did not exit'}
} finally {$p.Dispose()}`,{pid:previousServicePID,exe:orchestrator});
  }else{
   ps("$ErrorActionPreference='Stop';Restart-Service -Name StreamKitOrchestrator -ErrorAction Stop");
  }
  const recoveredHealth=await waitForInstalledHealth();
  result.service_after_restart=installedService();
  assert.ok(result.service_after_restart.ProcessId>0&&result.service_after_restart.ProcessId!==previousServicePID,'SCM restart must create a new controller process');
  assert.deepEqual(await endpoints(),result.endpoints,'SCM restart changed persistent audio endpoint identities');
  result.defaults_after_service_restart=defaults();
  assert.ok(defaultsPreserved(result.defaults_before,result.defaults_after_service_restart),'SCM restart changed existing audio defaults');
  result.scm_restarted=true;
  if(injectCrash){
   const recovered=bootProcesses(recoveredHealth);
   assert.deepEqual(recovered.service,result.service_after_restart,'Recovered service changed during verification');
   result.scm_crash_recovery={terminated_pid:previousServicePID,processes:recovered.processes};
  }
  if(!resume&&process.env.STREAM_KIT_ROLLBACK_CANDIDATE){
   const {verifyWindowsMaintenance}=require('./lib/windows-maintenance-acceptance.cjs');
   result.maintenance_rollback=await verifyWindowsMaintenance({program,data,output,control,request,baselineCommit:manifest.commit,
    candidate:path.resolve('artifacts/maintenance-platform'),candidateCommit:process.env.STREAM_KIT_ROLLBACK_CANDIDATE,
    candidateManifestDigest:process.env.STREAM_KIT_ROLLBACK_CANDIDATE_MANIFEST_SHA256,
    openssl:process.env.STREAM_KIT_ROLLBACK_OPENSSL,example:path.resolve('artifacts/maintenance-example/checkerboard.exe'),
    verifyApply:process.env.VERIFY_MAINTENANCE_APPLY==='true'});
  }
  if(resume&&fs.existsSync(path.resolve('lan-fixture/network.json'))){
   const {verifyWindowsLAN}=require('./lan-guest.cjs');
   result.lan_address_change=await verifyWindowsLAN({program,data,output,build:manifest.commit,ps});
   assert.equal(result.lan_address_change.passed,true);
  }
  // A failed PCM check still fails the resumed run. Preserve separately observed
  // service and LAN behavior in the same report for diagnosis.
  if(resume)assert.equal(result.pair.passed,true,'Installed native pair failed PCM verification');
  result.passed=true;
 }catch(error){result.error=error.message}
 finally{
  if(!keepForBoot){
   if(setupApiBaseline)capturePostInstallDiagnostics();
   if(installed){
    try {
     const uninstaller=path.join(program,'unins000.exe');
     result.cleanup_stage='verify_uninstaller_ownership';
     if(stage||resume||hostedWizard){
      verifyUninstallerServiceOwnership();
      ordinary(uninstaller);
     }
     result.cleanup_stage='run_uninstaller';
     const removal=execute(uninstaller,['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/LOG='+path.join(output,'uninstall.log')]);
     result.uninstall_exit=removal.status;
     result.cleanup_stage='verify_uninstall';
     result.service_removed=queryService('query')===null;
     result.data_preserved=fs.existsSync(config);
     if (result.installer_upgrade && result.installer_upgrade.upgrade_exit===0) {
      result.installer_upgrade.runtime_removed=Object.values(executablePaths).every(file=>!fs.existsSync(path.join(program,file)));
      assert.ok(result.installer_upgrade.runtime_removed,'Upgraded files remained after uninstall');
     }
     result.defaults_after=defaults();
     if(removal.status!==0||!result.service_removed||!result.data_preserved||!isDeepStrictEqual(result.defaults_after,result.defaults_before))result.passed=false;
     else result.cleanup_stage='completed';
    } catch(error) {
     result.passed=false;
     result.cleanup_error=error.message;
     result.error??=error.message;
    }
   }
   collectRuntimeLogs();
   result.audio_default_observations = audioDefaultObservations();
   if(stage||resume)result.phase=result.passed?'completed':'failed';
   result.finished_at=new Date().toISOString();save();
  }
 }
 process.exitCode=result.passed?0:1;
})().catch(error=>{
 result.passed=false;result.error=error.message;
 if(stage||resume)result.phase='failed';
 save();process.exitCode=1;
});

// Collect runtime logs under the existing elevation. Leave configuration and
// credentials in their protected data directory.
function collectRuntimeLogs(){
 if(!fs.existsSync(data))return;
 try{
  const copyLogs=directory=>{for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,entry.name);
   if(entry.isDirectory())copyLogs(file);
   else if(entry.isFile()&&/\.log(?:\.\d+)?$/.test(entry.name)&&fs.statSync(file).size<=10*1024*1024){
    const dest=path.join(output,'runtime-logs',path.relative(data,file));fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(file,dest);
   }
  }};copyLogs(data);
 }catch(error){result.log_collection_error=error.message}
}
