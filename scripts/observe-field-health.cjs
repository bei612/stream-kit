// Read-only joint field diagnostic. No service installation, packet or audio capture.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const adb = path.join(process.env.LOCALAPPDATA, 'Android/Sdk/platform-tools/adb.exe');
const pkg = 'io.github.bei612.streamkit';
const host = `
$ErrorActionPreference='Stop'
$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
$p=Get-Process -Name fuzhougulou,ByteWebHelper,orchestrator,web-server,sunshine,vmmemWSL -ErrorAction SilentlyContinue
$s=Get-CimInstance Win32_VideoController
@{commit=$m.CommittedBytes;limit=$m.CommitLimit;availableMB=$m.AvailableMBytes;
 screens=@($s|Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution);
 processes=@($p|Select-Object Name,Id,PrivateMemorySize64,WorkingSet64,Handles)}|ConvertTo-Json -Compress -Depth 4`;
async function read(file,...args) {
  const {stdout}=await run(file,args,{windowsHide:true,timeout:12000,maxBuffer:2**20});
  return stdout.trim();
}
async function tablet() {
  const pid=await read(adb,'-d','shell','pidof',pkg);
  if(!/^\d+$/.test(pid)) throw Error('Missing app');
  const logs=await read(adb,'-d','shell','logcat','-d','--pid='+pid,'-t','400','org.webrtc.Logging:I','*:S');
  const frames=[...logs.matchAll(/^(\d\d-\d\d [\d:.]+).*Frames received: (\d+)\. Dropped: (\d+)\. Rendered: (\d+)\. Render fps: (\d*(?:[.,]\d+)|\d+)/gm)].at(-1);
  return {pid,frame:frames ? {deviceTime:frames[1],received:+frames[2],dropped:+frames[3],rendered:+frames[4],fps:Number(frames[5].replace(',','.'))}:null};
}
async function padMemory() {
  const data=await read(adb,'-d','shell','dumpsys','meminfo',pkg);
  const match=data.match(/TOTAL PSS:\s+(\d+)\s+TOTAL RSS:\s+(\d+)/);
  if (!match) throw Error('No memory sample');
  return {pssKiB:+match[1],rssKiB:+match[2]};
}
async function guest() {
  // Do not start a stopped WSL distribution.
  const active=(await read('wsl.exe','--list','--running','--quiet')).replaceAll('\0','').split(/\r?\n/).find(s=>/^Ubuntu[\w.-]*$/i.test(s.trim()));
  if(!active) throw Error('No running Ubuntu');
  const cmd=(...args)=>read('wsl.exe','-d',active.trim(),'-e',...args);
  const [mem,pressure,events,containers]=await Promise.all([
    cmd('grep','-E','^(MemAvailable|SwapFree):','/proc/meminfo'),
    cmd('cat','/proc/pressure/memory'),cmd('grep','-E','^(oom_kill|pswpin|pswpout) ','/proc/vmstat'),
    cmd('docker','stats','--no-stream','--format','{{.Name}} {{.MemUsage}}')]);
  return {mem,pressure,events,containers:containers.split(/\r?\n/).filter(x=>/^(dh-|gulou-)/.test(x))};
}
async function observe(dir,hours) {
  if(!dir || !Number.isFinite(hours)||hours<=0||hours>72) throw Error('Expected new output directory and duration in hours (0,72]');
  fs.mkdirSync(dir);
  const started=performance.now();
  let next=0;
  while(next<hours*3600000) {
    const row={at:new Date().toISOString()};
    const probes={pad:tablet};
    if(next%30000===0) {
      probes.win=async()=>JSON.parse(await read('powershell.exe','-NoProfile','-NonInteractive','-Command',host));
      probes.gpu=()=>read('nvidia-smi.exe','--query-gpu=index,memory.used,memory.free,utilization.gpu,utilization.encoder','--format=csv,noheader,nounits');
    }
    if(next%60000===0) Object.assign(probes,{wsl:guest,padMemory});
    await Promise.all(Object.entries(probes).map(async ([key,get])=>{
      try {row[key]=await get()} catch(e) {row[key]={unavailable:true,code:e.code??'NO_SAMPLE'}}
    }));
    const file=path.join(dir,'samples.jsonl');
    fs.appendFileSync(file,JSON.stringify(row)+'\n');
    if(fs.statSync(file).size>240*1024*1024) throw Error('Evidence budget reached');
    next+=5000;
    const elapsed=performance.now()-started;
    if(elapsed>next) next=Math.ceil(elapsed/5000)*5000;
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,next-elapsed)));
  }
}
observe(process.argv[2],Number(process.argv[3])).catch(e=>{console.error(e.message);process.exitCode=1});
