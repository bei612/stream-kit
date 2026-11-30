// Runs as the ordinary CI user inside the separate LAN client namespace.
// Only observer counters are injected; transport, DNS, TLS and reconnect are
// the installed product's real implementations. No certificate/DNS overrides.
const assert=require('node:assert/strict');
const readline=require('node:readline');
const {engine,launchBrowser}=require('../../scripts/lib/test-browser.cjs');
const {waitForPageCondition}=require('../../scripts/lib/browser-condition.cjs');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);
let browser,page,watchURL,initialPeerCount,gatewayOrigin,managementOrigin;
const transportEvents=[];
let trackingStartedAt,initialPlaybackAt;
const NETWORK_RECOVERY_LIMIT_MS=180000;
const OFFER_AFTER_AUTHORITY_LIMIT_MS=15000;

function recordRequest(request){
  const url=new URL(request.url());
  let operation;
  if(url.origin===managementOrigin){
    operation=url.pathname.match(/^\/api\/v1\/client-sessions\/[^/]+\/connections\/[^/]+\/(heartbeat|resume|ticket)$/)?.[1];
    if(url.pathname==='/api/v1/watch/open')operation='watch_open';
  }else if(url.origin===gatewayOrigin && /\/host\/stream\/webrtc(?:\/[^/]+)?$/.test(url.pathname)){
    operation='webrtc';
  }
  if(!operation)return null;
  const event={operation,method:request.method(),elapsed_ms:Date.now()-trackingStartedAt};
  if(transportEvents.length>=64)transportEvents.shift();
  transportEvents.push(event);
  return event;
}

function observeRequests(){
  trackingStartedAt=Date.now();
  page.on('response',response=>{
    const event=recordRequest(response.request());
    if(!event)return;
    event.status=response.status();
    if(event.status<400 || event.operation==='webrtc')return;
    void response.json().then(body=>{
      if(/^[A-Z][A-Z0-9_]{0,47}$/.test(body?.code))event.code=body.code;
    }).catch(()=>{});
  });
  page.on('requestfailed',request=>{
    const event=recordRequest(request);
    if(event)event.error=request.failure()?.errorText.match(/^net::ERR_[A-Z_]+$/)?.[0]??'REQUEST_FAILED';
  });
}

async function browserReachability(){
  return page.evaluate(async()=>{
    try {
      const response=await fetch('/api/v1/health',{cache:'no-store',signal:AbortSignal.timeout(4000)});
      return {status:response.status};
    } catch(error) {
      return {error:error.name==='TimeoutError'?'TIMEOUT':'FETCH_FAILED'};
    }
  });
}

function recoveredAuthority(){
  const transportFailure=transportEvents.findIndex(event=>event.elapsed_ms>=initialPlaybackAt&&event.error);
  if(transportFailure<0)return {};
  const recovery=transportEvents.slice(transportFailure+1);
  const ticket=recovery.findIndex(event=>event.operation==='ticket'&&event.status===200);
  if(ticket<0)return {};
  return {ticket:recovery[ticket],
    offer:recovery.slice(ticket+1).find(event=>event.operation==='webrtc'&&event.method==='POST'&&event.status===201)};
}
function recoveryTimings(){
  const {ticket,offer}=recoveredAuthority();
  if(!offer)return null;
  return {ticket_elapsed_ms:ticket.elapsed_ms,offer_elapsed_ms:offer.elapsed_ms,
    offer_after_ticket_ms:offer.elapsed_ms-ticket.elapsed_ms};
}
function viewer(){
  return page?.frames().find(frame=>{
    try{const url=new URL(frame.url());return url.origin===gatewayOrigin&&url.pathname==='/stream.html';}catch{return false;}
  });
}
async function snapshot(){
  const frame=viewer();if(!frame)return {peer_count:0,viewer_frame:false};
  return frame.evaluate(async()=>{
    const peers=window.__networkPeers||[],peer=peers.at(-1),video=document.querySelector('video');
    if(!peer)return {peer_count:0};
    const stats=await peer.getStats(),items=[...stats.values()];
    const transport=items.find(s=>s.type==='transport'&&s.selectedCandidatePairId);
    const pair=transport?stats.get(transport.selectedCandidatePairId):items.find(s=>s.type==='candidate-pair'&&s.nominated&&s.state==='succeeded');
    const remote=pair?stats.get(pair.remoteCandidateId):null;
    const hostAddresses=new Set();
    for(const line of (peer.remoteDescription?.sdp||'').split(/\r?\n/)){
      if(!line.startsWith('a=candidate:'))continue;
      const [, , protocol, , address, , attribute, candidateType]=line.split(/\s+/);
      if(protocol?.toLowerCase()==='udp'&&attribute==='typ'&&candidateType==='host')hostAddresses.add(address);
    }
    return {peer_count:peers.length,state:peer.connectionState,
      frames:items.find(s=>s.type==='inbound-rtp'&&s.kind==='video')?.framesDecoded||0,
      audio_packets:items.find(s=>s.type==='inbound-rtp'&&s.kind==='audio')?.packetsReceived||0,
      presented_frames:window.__networkFrames||0,
      width:video?.videoWidth||0,remote_address:remote?.address??null,remote_port:remote?.port,
      remote_protocol:remote?.protocol,remote_host_addresses:[...hostAddresses].sort()};
  });
}
async function waitMedia(address,minPeers,timeout=120000,checkRecoveryOffer=false){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    if(checkRecoveryOffer){
      // The numeric HTTPS probe can succeed before the browser's resolver
      // recovers. Measure renegotiation from its first renewed media ticket.
      const {ticket,offer}=recoveredAuthority();
      if(ticket&&(offer?.elapsed_ms??Date.now()-trackingStartedAt)-ticket.elapsed_ms>OFFER_AFTER_AUTHORITY_LIMIT_MS)
        throw Error('Media offer exceeded the deadline after browser admission recovered');
    }
    // The permanent entry owns a cross-origin viewer iframe. Observe that
    // renderer's real peers, not the top-level management document.
    const state=await snapshot().catch(()=>({}));
    const addressRedacted=engine==='webkit'&&state.remote_address===null&&state.remote_protocol==='udp'&&
      Number.isInteger(state.remote_port)&&state.remote_host_addresses?.length===1&&state.remote_host_addresses[0]===address;
    if(state.state==='connected'&&state.peer_count>=minPeers&&state.frames>=30&&state.audio_packets>0&&
       (state.remote_address===address||addressRedacted)&&state.width>0){
      await waitForPageCondition(viewer(),frames=>window.__networkFrames>frames+10,state.presented_frames,{timeout:15000});
      return snapshot();
    }
    await new Promise(resolve=>setTimeout(resolve,300));
  }
  throw Error('Media did not reach the expected LAN address');
}
async function newObservedPage(instance){
  const context=await instance.newContext();
  await context.addInitScript(()=>{
    localStorage.setItem('mlSettings',JSON.stringify({videoSize:'720p',fps:30,bitrate:8000,videoCodec:'h264',dataTransport:'webrtc',forceVideoElementRenderer:true,canvasRenderer:false,playAudioLocal:false,microphone:false,enterFullscreenOnStreamStart:false,language:'en'}));
    window.__networkPeers=[];window.__networkFrames=0;
    const Original=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends Original{constructor(...args){super(...args);window.__networkPeers.push(this);}};
    const videos=new WeakSet();
    const observe=()=>{for(const video of document.querySelectorAll('video')){
      if(videos.has(video))continue;videos.add(video);
      const next=()=>{window.__networkFrames++;video.requestVideoFrameCallback(next);};
      video.requestVideoFrameCallback(next);
    }};
    new MutationObserver(observe).observe(document,{childList:true,subtree:true});observe();
  });
  return context.newPage();
}
async function command(message){
  if(message.action==='start'){
    const url=new URL(message.url);
    const hostname=message.hostname??'stream-kit-server.local';
    assert.match(hostname,/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/);
    assert.equal(url.origin,`https://${hostname}:19000`);assert.equal(url.pathname,'/watch');
    watchURL=url.href;
    managementOrigin=url.origin;
    gatewayOrigin=`https://${hostname}:18080`;
    browser=await launchBrowser({args:['--autoplay-policy=no-user-gesture-required']});
    page=await newObservedPage(browser);
    observeRequests();
    await page.goto(url.href,{timeout:30000});
    const result=await waitMedia(message.address,1);
    initialPeerCount=result.peer_count;
    initialPlaybackAt=Date.now()-trackingStartedAt;
    return {...result,browser_engine:engine};
  }
  if(message.action==='recover'){
    const result=await waitMedia(message.address,initialPeerCount+1,NETWORK_RECOVERY_LIMIT_MS,true);
    return {...result,recovery_timing:recoveryTimings()};
  }
  if(message.action==='close'){await browser?.close();browser=null;return {closed:true};}
  throw Error('Unknown client operation');
}
(async()=>{
  for await(const line of readline.createInterface({input:process.stdin})){
    const message=JSON.parse(line);
    try{process.stdout.write(JSON.stringify({id:message.id,result:await command(message)})+'\n');}
    catch(error){
      // Playwright exceptions may contain the capability URL. Retain only
      // public media counters, never raw errors, URL, cookies or page text.
      const state=page?await snapshot().catch(()=>null):null;
      const reachability=page?await browserReachability().catch(()=>null):null;
      const reason=error.message==='Media offer exceeded the deadline after browser admission recovered'
        ? 'Media offer timed out after admission'
        : String(error.message).match(/net::ERR_[A-Z_]+/)?.[0]||(error.name==='TimeoutError'?'TimeoutError':'Media readiness failed');
      let reopened=null;
      if(message.action==='recover'&&(reachability?.status===200||engine==='webkit')){
        const previousPage=page;
        let freshBrowser;
        try{
          if(engine==='webkit')freshBrowser=await launchBrowser();
          page=freshBrowser?await newObservedPage(freshBrowser):await previousPage.context().newPage();
          await page.goto(watchURL,{timeout:10000});
          reopened={passed:true,fresh_browser:!!freshBrowser,media:await waitMedia(message.address,1,25000)};
        }catch{
          reopened={passed:false,fresh_browser:!!freshBrowser,media:await snapshot().catch(()=>null)};
        }finally{
          if(freshBrowser)await freshBrowser.close().catch(()=>{});
          else if(page!==previousPage)await page.close().catch(()=>{});
          page=previousPage;
        }
      }
      process.stdout.write(JSON.stringify({id:message.id,error:'Browser '+message.action+' failed: '+reason,
        state,reachability,transport_events:transportEvents,reopened})+'\n');
    }
  }
})().finally(async()=>{await browser?.close();});
