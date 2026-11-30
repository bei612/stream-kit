// Fixture operator: provision an ordinary managed app and permanent entry,
// then supervise the independent browser through inherited stdio (not LAN).
const path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const {isIPv4}=require('node:net');
const readline=require('node:readline');

function verifySelectedMediaPath(media, clientPID, address, clientAddress) {
  if(media.remote_address===address)return media;
  // WebRTC stats permit a masked remote address. Correlate the selected port
  // with packet headers on this fixture's isolated client interface.
  assert.equal(process.env.BROWSER_ENGINE,'webkit');
  assert.equal(media.remote_address,null);
  assert.equal(media.remote_protocol,'udp');
  assert.deepEqual(media.remote_host_addresses,[address]);
  assert.ok(isIPv4(address)&&isIPv4(clientAddress));
  assert.ok(Number.isInteger(media.remote_port)&&media.remote_port>0&&media.remote_port<=65535);
  const observed=execFileSync('sudo',['-n','nsenter','-t',clientPID,'-n','--','tcpdump',
    '-p','-nn','-q','-c','8','-i','sknet-peer',
    `udp and src host ${address} and src port ${media.remote_port} and dst host ${clientAddress}`],
    {encoding:'utf8',timeout:5000,maxBuffer:8192,stdio:['ignore','pipe','pipe']});
  const prefix=`IP ${address}.${media.remote_port} > ${clientAddress}.`;
  const packets=observed.split('\n').filter(line=>line.includes(prefix)&&line.includes(': UDP, length ')).length;
  assert.equal(packets,8,'Expected packet headers from the selected test endpoint');
  return {...media,observed_udp_path:{address,client_address:clientAddress,port:media.remote_port,packets}};
}

module.exports=async function startMedia({config,api,clientPID,network,report,save,stableWatchOrigin}){
  const base='https://127.0.0.1:18080';
  const auth=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:config.moonlight_web.username,password:config.moonlight_web.password})});
  assert.ok(auth.ok);const cookie=auth.headers.get('set-cookie').split(';')[0];
  const native=(resource,method='GET',body)=>fetch(base+'/api'+resource,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  // Read-only observation: product LaunchApp must create and pair the renderer.
  // The fixture never POSTs /host, /pair or the renderer's /api/pin.
  const hosts=async()=>{
    const response=await native('/hosts');assert.ok(response.ok);
    const reader=response.body.getReader(),decoder=new TextDecoder();let pending='';
    try{for(;;){const {done,value}=await reader.read();assert.ok(!done,'Missing host snapshot');pending+=decoder.decode(value,{stream:true});const end=pending.indexOf('\n');if(end>=0)return JSON.parse(pending.slice(0,end)).hosts;}}
    finally{await reader.cancel();}
  };
  assert.deepEqual(await hosts(),[],'Fresh deployment must have no pre-paired renderer');
  report.fresh_gateway_before_launch=true;save();
  const app=await api('/apps/local','POST',{name:'Isolated LAN target',exe_path:'/usr/bin/xmessage',args:'-geometry 640x360 Stream-Kit-LAN',capture_mode:'desktop'});
  assert.equal(app.status,'ready');
  const watch=await api(`/apps/${app.id}/watch-link`,'POST');assert.ok(watch.enabled);
  if(stableWatchOrigin){
    assert.equal(watch.stable_origin,stableWatchOrigin);
    report.stable_watch_origin=watch.stable_origin;
  }
  const child=spawn('sudo',['--preserve-env=HOME,PATH,NODE_EXTRA_CA_CERTS,GITHUB_ACTIONS,RUNNER_ENVIRONMENT,BROWSER_ENGINE','nsenter','-t',clientPID,'-m','-n','--setuid='+process.getuid(),'--setgid='+process.getgid(),'--',process.execPath,path.resolve('tools/network-acceptance/browser.cjs')],{stdio:['pipe','pipe','ignore']});
  const requests=new Map();let sequence=0;
  readline.createInterface({input:child.stdout}).on('line',line=>{
    let message;try{message=JSON.parse(line);}catch{return;}
    const request=requests.get(message.id);if(!request)return;
    requests.delete(message.id);clearTimeout(request.timer);
    if(message.error){
      report.media_failure=message.state;
      report.browser_reachability=message.reachability;
      report.browser_transport_events=message.transport_events;
      report.browser_new_page_same_link=message.reopened;
      save();
      request.reject(Error(message.error));
    }
    else request.resolve(message.result);
  });
  const fail=()=>{for(const request of requests.values()){clearTimeout(request.timer);request.reject(Error('Independent browser exited'));}requests.clear();};
  child.on('error',fail);child.on('exit',fail);
  const send=(message,timeout=140000)=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{requests.delete(id);reject(Error('Independent browser response timeout'));},timeout);
    requests.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({...message,id})+'\n');
  });
  const close=async()=>{
    try{if(child.exitCode===null&&child.signalCode===null)await send({action:'close'},10000);}finally{child.stdin.end();}
    await api(`/apps/${app.id}/stop`,'POST');
  };
  try{
    const before=await send({action:'start',url:new URL(watch.path,stableWatchOrigin?watch.stable_origin:'https://stream-kit-server.local:19000').href,address:network.old_address});
    report.media_before=verifySelectedMediaPath(before,clientPID,network.old_address,network.client_address);
    const registered=await hosts();assert.equal(registered.length,1);assert.equal(registered[0].paired,'Paired');
    report.renderer_enrollment={automatic:true,host_count:registered.length,host_id:registered[0].host_id,paired:true,fixture_pairing_mutations:0};save();
    return {watchPath:watch.path,recover:async()=>{
      const after=await send({action:'recover',address:network.new_address},185000);
      report.media_after=verifySelectedMediaPath(after,clientPID,network.new_address,network.new_client_address||network.client_address);
      report.media_reconnected_without_reload=true;
      save();
    },close};
  }catch(error){await close().catch(()=>{});throw error;}
};
