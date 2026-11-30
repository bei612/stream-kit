// Real native listeners and remote WebRTC across a fixture-NIC address change.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const crypto=require('node:crypto');
assert.equal(process.platform,'linux');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.notEqual(process.getuid(),0);
const scratch=process.env.STREAM_KIT_NETWORK_FIXTURE;
assert.ok(scratch&&scratch.startsWith(process.env.RUNNER_TEMP+'/stream-kit-network.'));
const androidSerial=process.env.STREAM_KIT_NETWORK_ANDROID_SERIAL;
const androidHost=process.env.STREAM_KIT_NETWORK_ANDROID_HOST;
const root=path.resolve(androidSerial?'artifacts/input-runtime/opt/stream-kit':'artifacts/network-runtime/opt/stream-kit');
const data=path.join(scratch,'runtime'),tls=path.join(scratch,'tls');
const control=path.join(root,'orchestrator/orchestrator'),host='stream-kit-server.local';
const network=JSON.parse(fs.readFileSync(path.join(scratch,'network.json')));
assert.equal(network.prefix,24);
for(const address of [network.old_address,network.new_address,network.client_address])assert.match(address,/^(10\.253\.|172\.29\.|192\.168\.)\d+\.\d+$/);
const relocateClient=process.env.RELOCATE_CLIENT==='true';
const waitForClientExpiry=process.env.WAIT_FOR_CLIENT_LEASE_EXPIRY==='true';
const cycleClientInterface=process.env.CYCLE_CLIENT_INTERFACE==='true';
if(waitForClientExpiry||cycleClientInterface)assert.ok(relocateClient,'This condition requires both endpoints to relocate');
if(relocateClient){
  assert.ok(!androidSerial,'Client subnet relocation requires a browser-only fixture');
  assert.match(network.new_client_address,/^(10\.253\.|172\.29\.|192\.168\.)\d+\.\d+$/);
  assert.notEqual(network.new_subnet,network.subnet);
}
const clientPID=fs.readFileSync(path.join(scratch,'client.pid'),'utf8').trim();assert.match(clientPID,/^[1-9][0-9]*$/);
const report={schema_version:2,passed:false,scope:'Separate browser/Avahi network; native HTTPS and WebRTC recovery across a real private NIC address change.'+(androidSerial?' A signed Android APK uses a fixed unicast DNS entry on the same runtime.':' Browser participant only.'),acceptance_commit:process.env.GITHUB_SHA,network,observations:[]};
const requireDirectIPv4Media=process.env.REQUIRE_DIRECT_IPV4_MEDIA==='true';
report.require_direct_ipv4_media=requireDirectIPv4Media;
const stableWatchOrigin=process.env.VERIFY_STABLE_WATCH_ORIGIN==='true'?`https://${host}:19000`:null;
if(relocateClient)assert.ok(stableWatchOrigin && requireDirectIPv4Media,'Relocation requires the fixed watch origin and direct media');
const save=()=>fs.writeFileSync('artifacts/network-address-evidence/result.json',JSON.stringify(report,null,2));
function run(file,args){return execFileSync(file,args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim();}
const client=(...args)=>run('sudo',['nsenter','-t',clientPID,'-m','-n','--',...args]);
const clientIP=(...args)=>run('sudo',['-n','ip','-n','sknet-client',...args]);
const clientInterfaceUp=()=>JSON.parse(clientIP('-j','link','show','dev','sknet-peer'))[0].flags.includes('UP');
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
async function until(fn,label,ms=30000){const end=Date.now()+ms;do{try{const value=await fn();if(value)return value;}catch{}await delay(300);}while(Date.now()<end);throw Error('Timeout: '+label);}
const get=async url=>{const r=await fetch(url,{signal:AbortSignal.timeout(3000)});assert.ok(r.ok);return r;};
let child,exit,login,media,android;
async function main(){
  report.stage='initialize_native_deployment';save();
  run(control,['init-platform','--root',root,'--data-dir',data,'--control-port','19000','--gateway-port','18080']);
  const cp=path.join(data,'orchestrator.json'),gp=path.join(data,'gateway/config.json');
  const c=JSON.parse(fs.readFileSync(cp)),g=JSON.parse(fs.readFileSync(gp));
  c.server.bind_address='0.0.0.0:19000';c.server.tls_cert=path.join(tls,'server.crt');c.server.tls_key=path.join(tls,'server.key');c.server.cors_origins=['https://{host}:18080'];
  c.server.lan_tls={ca_cert:path.join(tls,'ca.crt'),ca_key:path.join(tls,'ca.key'),hosts:[host,'localhost','127.0.0.1','::1'],auto_detect:true,auto_interfaces:['sknet-server']};
  if(androidSerial){assert.match(androidHost,/^[a-z0-9-]+\.test$/);c.server.lan_tls.hosts.push(androidHost);}
  if(stableWatchOrigin){
    c.server.lan_tls.hosts=c.server.lan_tls.hosts.filter(name=>name!==host);
    c.server.lan_tls.watch_hostname=host;
  }
  c.moonlight_web.base_url='https://127.0.0.1:18080';c.moonlight_web.public_url='';c.components.web_server.health_check.url='https://127.0.0.1:18080/stream.html';
  g.web_server.bind_address='0.0.0.0:18080';g.web_server.certificate={certificate_pem:c.server.tls_cert,private_key_pem:c.server.tls_key};g.web_server.session_cookie_secure=true;g.web_server.control_plane_url='https://127.0.0.1:19000';
  c.components.web_server.env={...c.components.web_server.env,WEBRTC_ICE_SERVER_COUNT:'0'};
  fs.writeFileSync(cp,JSON.stringify(c));fs.writeFileSync(gp,JSON.stringify(g));
  // Use the same trusted CI leaf for the renderer's internal management API;
  // the operator's pairing requests also perform normal TLS verification.
  const sp=path.join(data,'sunshine/sunshine.conf');
  fs.writeFileSync(sp,fs.readFileSync(sp,'utf8').replace(/^pkey = .*$/m,'pkey = '+c.server.tls_key).replace(/^cert = .*$/m,'cert = '+c.server.tls_cert));
  run(control,['check-config','--config',cp]);run(c.components.web_server.exe_path,['--config-path',gp,'config','check']);
  report.runtime_commit=JSON.parse(fs.readFileSync(path.join(root,'platform-manifest.json'))).commit;
  report.configuration_hashes={control:hash(cp),gateway:hash(gp),renderer:hash(sp)};
  const trustHashes=()=>({ca_certificate:hash(c.server.lan_tls.ca_cert),ca_key:hash(c.server.lan_tls.ca_key),leaf_key:hash(c.server.tls_key)});
  report.initial_trust_hashes=trustHashes();
  const fd=fs.openSync(path.join(scratch,'control.log'),'w');
  child=spawn(control,['--config',cp],{cwd:data,stdio:['ignore',fd,fd]});fs.closeSync(fd);exit=once(child,'exit');
  report.control_pid=child.pid;
  await until(()=>get('https://127.0.0.1:19000/api/v1/health'),'control readiness');
  await until(()=>get('https://127.0.0.1:18080/config.js'),'gateway readiness');
  const auth=await fetch('https://127.0.0.1:19000/api/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:c.server.username,password:c.server.password})});assert.ok(auth.ok);login=(await auth.json()).data.token;
  const api=async(resource,method='GET',body)=>{const r=await fetch('https://127.0.0.1:19000/api/v1'+resource,{method,headers:{Authorization:'Bearer '+login,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});assert.ok(r.ok,'Management operation failed: '+method+' '+resource+' '+r.status);return (await r.json()).data;};
  const components=async()=>{const r=await fetch('https://127.0.0.1:19000/api/v1/components',{headers:{Authorization:'Bearer '+login},signal:AbortSignal.timeout(3000)});assert.ok(r.ok);return (await r.json()).data;};
  const before=await until(async()=>{const list=await components();return list.length===2&&list.every(x=>x.pid>0&&x.status==='running')?list:false;},'native component readiness');
  const nativeInfo=async()=>await(await get('http://127.0.0.1:47989/serverinfo')).text();
  const identity=(await until(nativeInfo,'renderer readiness')).match(/<uniqueid>([^<]+)<\/uniqueid>/)?.[1];assert.ok(identity);
  const pids=list=>list.map(x=>({name:x.name,pid:x.pid})).sort((a,b)=>a.name.localeCompare(b.name));
  report.initial_pids=pids(before);
  // New connections from the independent client validate the numeric address,
  // original CA and actual served leaf, not merely the on-disk certificate.
  function liveTLS(address,absentAddress){
    const disk=new crypto.X509Certificate(fs.readFileSync(c.server.tls_cert));
    assert.equal(disk.checkIP(address),address);
    if(absentAddress)assert.equal(disk.checkIP(absentAddress),undefined,'Removed address remains in leaf SAN');
    const listeners=[];
    for(const [port,resource] of [[19000,'/api/v1/health'],[18080,'/config.js']]){
      client('curl','--noproxy','*','--fail','--silent','--show-error','--max-time','3','--cacert',c.server.lan_tls.ca_cert,`https://${address}:${port}${resource}`);
      const pem=client('openssl','s_client','-connect',`${address}:${port}`,'-CAfile',c.server.lan_tls.ca_cert,'-verify_return_error','-verify_ip',address,'-showcerts');
      const leafPEM=pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
      assert.ok(leafPEM,'TLS peer did not present a certificate');
      const served=new crypto.X509Certificate(leafPEM[0]);
      assert.equal(served.fingerprint256,disk.fingerprint256,'Listener has not reloaded the current leaf');
      assert.equal(served.checkIP(address),address);
      if(absentAddress)assert.equal(served.checkIP(absentAddress),undefined);
      listeners.push({port,numeric_ip_https:true,fingerprint256:served.fingerprint256,subject_alt_name:served.subjectAltName});
    }
    return {leaf_sha256:hash(c.server.tls_cert),listeners};
  }
  async function observe(address){
    report.stage='resolve_'+address;save();
    const resolved=await until(()=>{const text=client('avahi-resolve-host-name','-4',host);return text.endsWith('\t'+address)?text:false;},'remote multicast resolution',60000);
    const records=await until(()=>{const text=client('avahi-browse','-rpt','_nvstream._tcp');return text.split('\n').find(x=>x.startsWith('=;')&&x.includes(';'+host+';'+address+';47989;'));},'renderer service discovery',60000);
    const curl=(port,resource,...options)=>client('curl','--noproxy','*','--fail','--silent','--show-error','--max-time','5','--cacert',path.join(tls,'ca.crt'),...options,`https://${host}:${port}${resource}`);
    const health=JSON.parse(curl(19000,'/api/v1/health'));assert.ok(health);
    const configs=[];
    for(const mode of [[],['--http1.1']]){
      const text=curl(18080,'/config.js',...mode,'--write-out','\nSK_HTTP:%{http_version}');
      const index=text.lastIndexOf('\nSK_HTTP:');assert.ok(index>0);
      const body=text.slice(0,index),prefix='window.__CONFIG_JS__ = ';assert.ok(body.startsWith(prefix));
      const config=JSON.parse(body.slice(prefix.length));
      configs.push({requested:mode.length?'http1.1':'default',http_version:text.slice(index+9),control_plane_url:config.control_plane_url});
    }
    const observation={address,resolved,renderer_service:records,control_https:true,gateway_https:true,configs,public_control_host_correct:false};
    report.observations.push(observation);save();
    assert.ok(configs.every(x=>x.control_plane_url===`https://${host}:19000`||x.control_plane_url===`https://${host}:19000/`),'Gateway leaked or retained the wrong control hostname');
    observation.public_control_host_correct=true;save();
  }
  report.tls_before=await until(()=>liveTLS(network.old_address,network.new_address),'initial automatic numeric-IP TLS',45000);save();
  await observe(network.old_address);
  report.stage='start_remote_media';save();
  media=await require('./media.cjs')({config:c,api,clientPID,network,report,save,stableWatchOrigin});
  if(requireDirectIPv4Media)assert.deepEqual(report.media_before.remote_host_addresses,[network.old_address]);
  if(androidSerial){
    report.stage='start_android_media';save();
    android=require('./android.cjs')({scratch,api,report,save,hostname:androidHost,serial:androidSerial});
    await android.start(media.watchPath,network.old_address);
  }
  let originalViewer;
  if(waitForClientExpiry){
    const session=await until(async()=>{
      const sessions=(await api('/stream-sessions')).filter(current=>
        current.state==='running' && Object.keys(current.connections).length===1);
      return sessions.length===1 && sessions[0];
    },'one running session with one viewer',15000);
    assert.ok(session.session_id,'Missing managed session identity');
    originalViewer={session:session.session_id,connection:Object.keys(session.connections)[0]};
  }
  report.stage='change_owned_nic';save();
  const addresses=JSON.parse(run('ip',['-j','address','show','dev','sknet-server']))[0].addr_info.filter(x=>x.family==='inet');
  assert.deepEqual(addresses.map(x=>[x.local,x.prefixlen]),[[network.old_address,network.prefix]]);
  run('sudo',['ip','address','del',`${network.old_address}/${network.prefix}`,'dev','sknet-server']);
  if(cycleClientInterface){
    assert.equal(clientInterfaceUp(),true);
    clientIP('link','set','dev','sknet-peer','down');
    assert.equal(clientInterfaceUp(),false);
    report.client_interface_observed_down=true;
    save();
  }
  if(android)await android.disconnected();
  if(originalViewer){
    report.stage='wait_for_original_lease_expiry';save();
    const expired=await until(async()=>{
      const session=await api(`/stream-sessions/${originalViewer.session}`);
      return !session.connections[originalViewer.connection] && session;
    },'the isolated viewer lease to expire',35000);
    report.expired_viewer_while_disconnected=true;
    report.runtime_state_after_viewer_expiry=expired.state;
    save();
  }
  const changeStarted=Date.now();
  if(relocateClient){
    const addresses=()=>JSON.parse(clientIP('-j','-4','address','show','dev','sknet-peer'))[0].addr_info.map(address=>address.local).sort();
    assert.deepEqual(addresses(),[network.client_address]);
    clientIP('address','del',`${network.client_address}/${network.prefix}`,'dev','sknet-peer');
    clientIP('address','add',`${network.new_client_address}/${network.prefix}`,'dev','sknet-peer');
    report.current_client_addresses=addresses();
    assert.deepEqual(report.current_client_addresses,[network.new_client_address]);
    save();
  }
  run('sudo',['ip','address','add',`${network.new_address}/${network.prefix}`,'dev','sknet-server']);
  if(cycleClientInterface){
    clientIP('link','set','dev','sknet-peer','up');
    assert.equal(clientInterfaceUp(),true);
    report.client_interface_observed_up=true;
    save();
  }
  if(android)android.publishAddress(network.new_address);
  report.tls_after=await until(()=>liveTLS(network.new_address,network.old_address),'automatic leaf issuance and both live listener reloads',45000);
  report.tls_refresh_elapsed_ms=Date.now()-changeStarted;
  assert.notEqual(report.tls_after.leaf_sha256,report.tls_before.leaf_sha256,'Address migration did not replace the leaf');
  report.old_san_removed=true;save();
  await observe(network.new_address);
  report.stage='recover_remote_media';save();
  await media.recover();
  if(originalViewer){
    const current=await api(`/stream-sessions/${originalViewer.session}`);
    assert.equal(current.connections[originalViewer.connection]?.role,'viewer','Original lease must resume as a viewer');
    report.original_viewer_lease_resumed=true;
    save();
  }
  if(android){report.stage='recover_android_media';save();await android.recover(network.new_address);}
  if(requireDirectIPv4Media)assert.deepEqual(report.media_after.remote_host_addresses,[network.new_address]);
  let oldReachable=true;
  try{client('curl','--noproxy','*','--fail','--silent','--max-time','3','--cacert',path.join(tls,'ca.crt'),'--resolve',`${host}:19000:${network.old_address}`,`https://${host}:19000/api/v1/health`);}catch{oldReachable=false;}
  assert.equal(oldReachable,false,'Old numeric address still reachable');
  assert.equal((await nativeInfo()).match(/<uniqueid>([^<]+)<\/uniqueid>/)?.[1],identity);
  assert.deepEqual(pids(await components()),report.initial_pids,'Components restarted during address change');
  assert.equal(child.exitCode,null);assert.equal(child.signalCode,null);process.kill(report.control_pid,0);
  assert.deepEqual({control:hash(cp),gateway:hash(gp),renderer:hash(sp)},report.configuration_hashes);
  assert.deepEqual(trustHashes(),report.initial_trust_hashes,'Original CA or private key changed');
  report.old_address_unreachable=true;report.renderer_identity_preserved=true;report.components_not_restarted=true;report.control_not_restarted=true;report.configuration_unchanged=true;report.ca_and_private_keys_unchanged=true;report.leaf_reissued=true;report.passed=true;report.stage='complete';save();
}
main().catch(error=>{report.error=error.message.replaceAll(login||'__no_token__','[redacted]');process.exitCode=1;}).finally(async()=>{
  if(android)try{android.close();}catch{report.passed=false;report.android_cleanup_failed=true;process.exitCode=1;}
  if(media)try{await media.close();report.target_stopped=true;}catch{report.passed=false;report.cleanup_failed=true;process.exitCode=1;}
  if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([exit,delay(15000,undefined,{ref:false}).then(()=>{if(child.exitCode===null){child.kill('SIGKILL');report.cleanup_forced=true;report.passed=false;process.exitCode=1;}})]);}
  report.finished_at=new Date().toISOString();save();console.log(JSON.stringify({passed:report.passed,stage:report.stage,error:report.error}));
});
