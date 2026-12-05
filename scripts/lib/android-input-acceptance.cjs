// Uses the published native APK through its ordinary Activity/HTTPS APIs.
// A separate testOnly UI observer reads roles/bounds through public Android
// instrumentation APIs. No product hooks, alternate transport or input mocks.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {execFile,execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {targetInputObserver,untilInput:until}=require('./target-input-observer.cjs');

function androidParticipant({adb,serial,report,save=()=>{},watchHostname='10.0.2.2'}) {
  assert.match(serial,/^emulator-[0-9]+$/);
  const activity='io.github.bei612.streamkit/com.limelight.streamkit.ManagedActivity';
  const state=report?(report.android_participant={role_waits:[],launches:[],scope:'Test-only accessibility root and exact fixed-state classifications; no UI content, links or permission bypass'}):null;
  const allowedStates=new Set(['unknown','entry_ready','waiting','starting','connecting','reconnecting','ready','audio_output_failed','initialize_failed','admission_failed','authority_failed','link_expired','disconnected','link_invalid','bookmark_unreadable']);
  const terminalStates=new Set(['audio_output_failed','initialize_failed','admission_failed','authority_failed','link_expired','link_invalid']);
  const run=(...args)=>{
    try{return execFileSync(adb,['-s',serial,...args],{encoding:'utf8',windowsHide:true,timeout:20000,stdio:['ignore','pipe','pipe']});}
    catch(error){
      // Never include command arguments or general adb output: an Activity
      // launch contains the durable watching capability. UI dump diagnostics
      // are restricted to known, non-content-bearing failure classifications.
      const stderr=String(error.stderr||'');
      const reason=/could not get idle state/i.test(stderr)?'accessibility_not_idle'
        :/null root node/i.test(stderr)?'accessibility_root_unavailable'
        :/device offline/i.test(stderr)?'device_offline':'command_failed';
      throw Error(`Android acceptance command failed: ${args.slice(0,2).join(' ')}; reason=${reason}; code=${error.code||'none'}; exit=${error.status}; signal=${error.signal||'none'}`);
    }
  };
  const runDiagnosticWithin=(timeout,...args)=>new Promise((resolve,reject)=>execFile(adb,['-s',serial,...args],{encoding:'utf8',windowsHide:true,timeout},(error,output)=>{
    if(error)reject(Object.assign(Error('Android diagnostic command failed'),{timedOut:error.killed===true}));
    else resolve(output);
  }));
  const runDiagnostic=(...args)=>runDiagnosticWithin(20000,...args);
  const snapshot=()=>{
    const output=run('shell','am','instrument','-w','io.github.bei612.streamkit.inputobserver/.Observer');
    assert.ok(/INSTRUMENTATION_CODE: -1/.test(output),'Android UI observer failed');
    assert.ok(/INSTRUMENTATION_RESULT: snapshot=complete/.test(output),'Android UI snapshot failed');
    const role=output.match(/INSTRUMENTATION_RESULT: role=(controller|viewer|other)\b/);
    const bounds=output.match(/INSTRUMENTATION_RESULT: window=(\d+),(\d+),(\d+),(\d+)/);
    const status=output.match(/INSTRUMENTATION_RESULT: state=([a-z_]+)\b/),root=output.match(/INSTRUMENTATION_RESULT: root=(client|no_root|other_app)\b/),opened=output.match(/INSTRUMENTATION_RESULT: toolbar_opened=(true|false)\b/);
    const closed=output.match(/INSTRUMENTATION_RESULT: toolbar_closed=(true|false)\b/);
    const foreground=output.match(/INSTRUMENTATION_RESULT: foreground=(client|keyguard|system_ui|permission_controller|launcher|other|none)\b/);
    assert.ok(role&&bounds&&status&&root&&opened&&closed&&foreground&&allowedStates.has(status[1]),'Incomplete Android UI snapshot');
    return {role:role[1],bounds:bounds.slice(1).map(Number),state:status[1],root:root[1],foreground:foreground[1],toolbar_opened:opened[1]==='true',toolbar_closed:closed[1]==='true'};
  };
  const launch=(mode,...args)=>{
    const record={mode,started_at_ms:Date.now(),acknowledged:false};
    if(state){state.launches.push(record);save();}
    const output=run('shell','am','start','-W','-n',activity,...args);
    record.finished_at_ms=Date.now();
    record.acknowledged=/^Status: ok\s*$/m.test(output);
    record.launch_state=output.match(/^LaunchState: (COLD|WARM|HOT|UNKNOWN)\s*$/m)?.[1] || 'unclassified';
    if(state)save();
    assert.ok(record.acknowledged,'Android did not acknowledge Activity start');
  };
  const playoutErrors=async()=>{
    // These message prefixes and start-error enums are from the actual pinned
    // 150.7871.01 AAR. Only classified events and explicit integer codes leave
    // memory; no raw log message, stack, intent or UI content is retained.
    const diagnostics={started_at_ms:Date.now(),events:[]};
    try {
      const pids=(await runDiagnostic('shell','pidof','io.github.bei612.streamkit')).trim().split(/\s+/);
      assert.ok(pids.length>0&&pids.every(pid=>/^[1-9][0-9]*$/.test(pid)),'Native client PID unavailable');
      diagnostics.application_pids=pids.map(Number);diagnostics.observed_error_count=0;
      for(const pid of pids){
        const output=await runDiagnostic('logcat','-d','--pid',pid,'-v','brief','-s','WebRtcAudioTrackExternal:E','WebRtcAudioTrack:E','org.webrtc.Logging:E','*:S');
        for(const line of output.split(/\r?\n/)){
          const tagged=line.match(/^E\/(WebRtcAudioTrackExternal|WebRtcAudioTrack|org\.webrtc\.Logging)\s*\(\s*[0-9]+\):\s*(.*)$/);if(!tagged)continue;
          let message=tagged[2];
          if(tagged[1]==='org.webrtc.Logging'){
            // The SDK's default JUL logger wraps its real component tag here.
            const wrapped=message.match(/^(?:WebRtcAudioTrackExternal|WebRtcAudioTrack): (.*)$/);if(!wrapped)continue;message=wrapped[1];
          }
          let event;
          const write=message.match(/^(?:Run-time playback error: )?AudioTrack\.write failed: (-?[0-9]+)$/);
          const count=message.match(/^AudioTrack\.write played invalid number of bytes: (-?[0-9]+)$/);
          const start=message.match(/^Start playout error: (AUDIO_TRACK_START_EXCEPTION|AUDIO_TRACK_START_STATE_MISMATCH)\./);
          if(write)event={kind:'write_failed',error_code:Number(write[1])};
          else if(count)event={kind:'invalid_write_count',byte_count:Number(count[1])};
          else if(/^Init playout error: /.test(message))event={kind:'init_failed'};
          else if(start){event={kind:'start_failed',sdk_code:start[1]};const mismatch=message.match(/AudioTrack\.play failed - incorrect state :(-?[0-9]+)$/);if(mismatch)event.play_state=Number(mismatch[1]);}
          else if(/^Run-time playback error: /.test(message))event={kind:'runtime_failed'};
          else if(message==='Invalid audio state')event={kind:'invalid_state'};
          if(event){diagnostics.observed_error_count++;if(diagnostics.events.length<32)diagnostics.events.push({process_id:Number(pid),...event});}
        }
      }
      diagnostics.available=true;
    }catch{diagnostics.available=false;diagnostics.unavailable_reason='sdk_error_metadata_unavailable';}
    diagnostics.finished_at_ms=Date.now();return diagnostics;
  };
  const role=async controller=>{
    const wait={expected_role:controller?'controller':'viewer',started_at_ms:Date.now(),timeout_ms:30000,samples:[]};
    if(state){state.role_waits.push(wait);save();}
    try {
      const result=await until(()=>{
        const view=snapshot(),[left,top,right,bottom]=view.bounds,sample={at_ms:Date.now(),...view};wait.samples.push(sample);
        if(!wait.first_terminal&&terminalStates.has(view.state))wait.first_terminal=sample;
        if(state)save();
        return view.role===wait.expected_role&&view.toolbar_closed&&right>left&&bottom>top?view:false;
      },'Android role update',30000);
      wait.completed_at_ms=Date.now();if(state)save();return result;
    } catch(error){
      wait.failed_at_ms=Date.now();wait.failure='role_wait_failed';if(state)save();
      wait.playout_errors=await playoutErrors();if(state)save();throw error;
    }
  };
  async function statistics(timeoutMs) {
    const result={started_at_ms:Date.now()};
    try {
      const output=await runDiagnosticWithin(timeoutMs,'shell','am','instrument','-w','-e','action','diagnostics','io.github.bei612.streamkit.inputobserver/.Observer');
      assert.ok(/INSTRUMENTATION_CODE: -1/.test(output)&&/INSTRUMENTATION_RESULT: snapshot=complete/.test(output),'Statistics observer failed');
      const field=(key,pattern)=>output.match(new RegExp('^INSTRUMENTATION_RESULT: '+key+'=('+pattern+')\\s*$','m'))?.[1];
      const available=field('statistics_available','true|false'),fresh=field('statistics_fresh','true|false'),reason=field('reason','complete|root_unavailable|toolbar_unavailable|statistics_button_unavailable|statistics_not_ready|statistics_stale');
      assert.ok(available&&fresh&&reason,'Missing statistics classification');
      result.ui={available:available==='true',fresh:fresh==='true',reason,root:field('root','client|no_root|other_app'),playback:field('playback','playing|paused|waiting|failed|unknown'),sound:field('sound','on|off|unknown'),statistics_closed:field('statistics_closed','true|false')==='true',toolbar_closed:field('toolbar_closed','true|false')==='true'};
      result.ui.audio_fresh=field('audio_fresh','true|false')==='true';
      result.ui.video_fresh=field('video_fresh','true|false')==='true';
      const codec=field('codec_name','[A-Za-z][A-Za-z0-9_-]{0,31}');if(codec!==undefined)result.ui.codec_name=codec;
      for(const key of ['audio_packets','video_packets','video_frames','clock_rate','audio_channels','total_samples_received','concealed_samples']){const value=field(key,'[0-9]+');if(value!==undefined){const count=Number(value);assert.ok(Number.isSafeInteger(count),'Invalid statistics count');result.ui[key]=count;}}
      for(const key of ['total_samples_duration','total_audio_energy']){const value=field(key,'[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?');if(value!==undefined){const number=Number(value);assert.ok(Number.isFinite(number)&&number>=0&&number<=1e12,'Invalid statistics value');result.ui[key]=number;}}
    }catch(error){result.ui={available:false,fresh:false,reason:error.timedOut?'statistics_observer_timeout':'statistics_observer_unavailable'};}
    result.finished_at_ms=Date.now();
    return result;
  }
  return {
    async connect(link){
      const parsed=new URL(link);assert.equal(parsed.protocol,'https:');assert.equal(parsed.hostname,watchHostname);
      launch('view_link','-a','android.intent.action.VIEW','-d',link);
      await role(false);
    },
    async reopen() {
      launch('resume_activity','-a','android.intent.action.MAIN');
      await role(false);
    },
    async reopenBookmark(controller = false) {
      launch('open_saved_bookmark','-a','android.intent.action.MAIN');
      const output = run('shell','am','instrument','-w','-e','action','open-bookmark','io.github.bei612.streamkit.inputobserver/.Observer');
      assert.match(output.trim(),/^INSTRUMENTATION_RESULT: bookmark_action=true\s*\r?\nINSTRUMENTATION_CODE: -1$/m,'Saved bookmark was not available through the regular UI');
      await role(controller);
    },
    installedPackage() {
      const result=run('shell','dumpsys','package','io.github.bei612.streamkit');
      const version=Number(result.match(/^\s*versionCode=(\d+)\b/m)?.[1]);
      const firstInstall=result.match(/^\s*firstInstallTime=([\d: -]+)\s*$/m)?.[1].trim();
      assert.ok(Number.isSafeInteger(version)&&version>0&&firstInstall,'Unable to verify installed release identity');
      return {version,firstInstall};
    },
    async installUpdate(apk) {
      const output=await runDiagnostic('install','-r',apk);
      assert.match(output,/^Success\s*$/m,'Android package replacement did not succeed');
    },
    async denyMicrophonePermission(report, save) {
      const readPermission=()=>{
        const output=run('shell','dumpsys','package','io.github.bei612.streamkit');
        const permission=output.match(/^\s*android\.permission\.RECORD_AUDIO: granted=(true|false), flags=\[([^\]\r\n]*)\]/m);
        assert.ok(permission,'Unable to observe Android microphone permission');
        return {granted:permission[1]==='true', user_set:/\bUSER_SET\b/.test(permission[2])};
      };
      report.os_before=readPermission();save();
      assert.deepEqual(report.os_before,{granted:false,user_set:false});
      const output=await runDiagnostic('shell','am','instrument','-w','-e','action','deny-microphone','io.github.bei612.streamkit.inputobserver/.Observer');
      report.ui=output.match(/^INSTRUMENTATION_RESULT: mic_denial=([a-z_]+)\s*$/m)?.[1] || 'observer_failed';
      report.client_root=output.match(/^INSTRUMENTATION_RESULT: mic_denial_client_root=(client|no_root|other_app)\s*$/m)?.[1] || 'unknown';
      report.toolbar_handle=output.match(/^INSTRUMENTATION_RESULT: mic_denial_toolbar_handle=(true|false)\s*$/m)?.[1] === 'true';
      report.toolbar_panel=output.match(/^INSTRUMENTATION_RESULT: mic_denial_toolbar_panel=(true|false)\s*$/m)?.[1] === 'true';
      report.os_after=readPermission();
      save();
      assert.equal(report.ui,'denied','Android system microphone prompt did not complete with denial');
      assert.deepEqual(report.os_after,{granted:false,user_set:true});
    },
    async prepareExhibitColdStart() {
      assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
      assert.equal(process.env.GITHUB_ACTIONS,'true');
      await runDiagnostic('shell','am','force-stop','io.github.bei612.streamkit');
      await runDiagnostic('shell','pm','grant','io.github.bei612.streamkit','android.permission.RECORD_AUDIO');
    },
    async withoutGuestNetwork(action) {
      assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
      assert.equal(process.env.GITHUB_ACTIONS,'true');
      const radios=[['wifi','wifi_on'],['data','mobile_data']];
      const read=async setting=>(await runDiagnostic('shell','settings','get','global',setting)).trim();
      const prior=await Promise.all(radios.map(([,setting])=>read(setting)));
      assert.ok(prior.every(value=>value==='0'||value==='1')&&prior.includes('1'),'Unexpected guest radio configuration');
      try {
        for (const [radio] of radios) await runDiagnostic('shell','svc',radio,'disable');
        await until(async()=> (await Promise.all(radios.map(([,setting])=>read(setting)))).every(value=>value==='0'),'Owned emulator radios disabled',10000);
        return await action();
      } finally {
        const restored=await Promise.allSettled(radios.map(([radio],index)=>runDiagnostic('shell','svc',radio,prior[index]==='1'?'enable':'disable')));
        assert.ok(restored.every(result=>result.status==='fulfilled'),'Unable to restore both guest radios');
        await until(async()=> (await Promise.all(radios.map(([,setting])=>read(setting)))).every((value,index)=>value===prior[index]),'Owned emulator radios restored',10000);
      }
    },
    role,
    waitForState(expected, timeoutMs){
      assert.ok(allowedStates.has(expected));
      return until(()=>{const current=snapshot();return current.root==='client'&&current.state===expected?current:false;},
        'Android state '+expected,timeoutMs);
    },
    async mediaStatistics(timeoutMs){
      const result=await statistics(timeoutMs);
      if(state){(state.media_statistics||=[]).push(result);save();}
      return result.ui;
    },
    async diagnostics(){
      const result=await statistics(35000);
      result.sdk=await playoutErrors();result.finished_at_ms=Date.now();
      if(state){(state.diagnostics||=[]).push(result);save();}return result;
    },
    key(){run('shell','input','keyevent','KEYCODE_A');},
    async tap(controller){
      // Connecting accessibility can briefly return no active root. Wait for
      // the expected visible role just as connection/transfer checks already do.
      const {bounds:[left,top,right,bottom]}=await role(controller);
      // The published Activity centers the video in its main area. Exercise an
      // ordinary center-window tap, independent of SurfaceView accessibility.
      // Success still requires an actual pointer-down event at the remote target.
      run('shell','input','tap',String(Math.floor((left+right)/2)),String(Math.floor((top+bottom)/2)));
    },
    close(){run('shell','input','keyevent','KEYCODE_HOME');},
  };
}

async function verifyAndroidUpgrade({android,api,sessionId,report,save,apk}) {
  const baseline=JSON.parse(fs.readFileSync('artifacts/android-input-evidence/upgrade-baseline.json','utf8'));
  const candidate=JSON.parse(fs.readFileSync('artifacts/input-download/provenance.json','utf8'));
  assert.equal(createHash('sha256').update(fs.readFileSync(apk)).digest('hex'),candidate.apk_sha256);
  const state=report.android_upgrade={passed:false,baseline_tag:baseline.tag,baseline_version_code:baseline.version_code,candidate_version_code:candidate.version_code};
  save();
  const installed=android.installedPackage();
  assert.equal(installed.version,baseline.version_code);
  const route='/stream-sessions/'+sessionId;
  async function participant() {
    const state=await api(route);
    return Object.values(state.connections).find(connection=>connection.client_type==='android');
  }
  const original=await until(participant,'Android baseline admitted');
  android.close();
  await until(async()=>!(await participant()),'Android baseline leaves before replacement',20000);
  await android.installUpdate(apk);
  const updated=android.installedPackage();
  assert.equal(updated.version,candidate.version_code);
  assert.equal(updated.firstInstall,installed.firstInstall,'Android package replacement reset the installation identity');
  state.installed_in_place=true;save();

  await android.reopenBookmark();
  const restored=await until(participant,'Updated Android opens original bookmark',15000);
  assert.notEqual(restored.connection_id,original.connection_id);
  assert.equal(restored.role,'viewer');
  assert.equal(restored.microphone_live,false);
  Object.assign(state,{passed:true,stored_bookmark_reopened_without_reimport:true,viewer_authority_restored_without_microphone:true});
  save();
}

async function verifyAndroidInput({android,page,api,sessionId,app,example,report,save}) {
  const state=report.target_input={passed:false,phases:[],scope:'Published Android APK and real Web viewer share one native renderer; actual target key/touch delivery and cooperative transfer/revocation. Hostile Web packet rejection has separate Windows evidence. No physical-device, audio-quality or local ToDesk coexistence claim.'};save();
  const {snapshot,focus}=await targetInputObserver(app,example);
  const route='/stream-sessions/'+sessionId;
  const web=await page.evaluate(()=>window.app.getStream().mediaAccess.connectionId);
  const joined=await api(route);const ids=Object.keys(joined.connections);
  assert.equal(ids.length,2);assert.ok(ids.includes(web));const native=ids.find(id=>id!==web);
  state.android_connection_id=native;state.web_connection_id=web;
  const webRole=controller=>page.waitForFunction(r=>window.app.getStream().mediaAccess.role===r,controller?'controller':'viewer',{timeout:15000});
  async function recoveredNativeMedia(label) {
    await until(async()=>{
      const status=await api('/media-control');
      const media=status.observations?.[sessionId];
      return status.observations_valid&&media?.subscribers===2&&media.upstream_active;
    },`Android shares existing upstream after ${label}`,10000);
    const started=Date.now();
    const deadline=started+65000;
    const ui=await until(async()=>{
      const remaining=deadline-Date.now();
      if(remaining<=0)return false;
      const ui=await android.mediaStatistics(Math.min(35000,remaining));
      return ui.available&&ui.audio_fresh&&ui.video_fresh&&ui.video_frames>0&&ui.audio_packets>0&&ui.toolbar_closed&&ui.statistics_closed?ui:false;
    },`Android resumes fresh native media after ${label}`,65000);
    return {native_audio_packets:ui.audio_packets,native_video_frames:ui.video_frames,media_observation_elapsed_ms:Date.now()-started};
  }
  async function nativeInput(label,allowed) {
    await android.role(allowed);focus();const before=snapshot();
    state.pending_phase={label,allowed,before,started_at_ms:Date.now()};save();
    android.key();
    if(allowed)await until(()=>snapshot().keys>before.keys,'Android key delivered');
    await android.tap(allowed);
    if(allowed)await until(()=>snapshot().clicks>before.clicks,'Android touch delivered');
    else await delay(1000);
    focus();const after=snapshot();
    if(!allowed)assert.deepEqual(after,before,'Viewer Android reached the target');
    state.phases.push({label,before,after});delete state.pending_phase;save();
  }
  try {
    const first=await api(route+'/controller/'+native,'POST');await nativeInput('android_controller',true);
    const transferred=await api(route+'/controller/'+web,'PUT',{expected_controller_connection_id:native,expected_control_epoch:first.control_epoch});
    assert.equal(transferred.controller_connection_id,web);await webRole(true);await nativeInput('old_android_denied',false);
    focus();const before=snapshot();await page.evaluate(()=>window.app.focusInput());
    await page.keyboard.down('c');await delay(120);await page.keyboard.up('c');
    await until(()=>snapshot().keys>before.keys,'Web key after transfer');
    const video=page.locator('video'),box=await video.boundingBox();assert.ok(box);
    await video.click({position:{x:box.width/2,y:box.height/2},delay:100});await until(()=>snapshot().clicks>before.clicks,'Web click after transfer');
    state.phases.push({label:'web_controller',before,after:snapshot()});save();
    await api(route+'/controller','DELETE');await webRole(false);
    focus();const revoked=snapshot();await page.evaluate(()=>window.app.focusInput());await page.keyboard.press('d');await delay(1000);
    assert.deepEqual(snapshot(),revoked,'Revoked Web reached target');
    state.phases.push({label:'web_revoked',before:revoked,after:snapshot()});save();
    await api(route+'/controller/'+native,'POST');await nativeInput('android_regranted',true);
    await api(route+'/controller','DELETE');await nativeInput('android_revoked',false);

    const lifecycle=report.android_lifecycle={passed:false};
    const held=await api(route+'/controller/'+native,'POST');
    await android.role(true);
    assert.ok(held.native_instance_id,'Expected a registered native renderer instance');
    lifecycle.controller_before_background=true;save();
    android.close();
    const background=await until(async()=>{
      const session=await api(route);
      return !session.connections[native]&&!session.controller_connection_id?session:false;
    },'Android background releases connection and controller',30000);
    assert.ok(background.control_epoch>held.control_epoch);
    assert.equal(background.native_instance_id,held.native_instance_id);
    assert.equal(background.connections[web]?.role,'viewer');
    lifecycle.background_released_connection=true;save();

    await android.reopen();
    const foreground=await until(async()=>{
      const session=await api(route);
      const participant=Object.values(session.connections).find(connection=>connection.client_type==='android');
      return participant ? {session,participant} : false;
    },'Android foreground registers viewer',15000);
    assert.notEqual(foreground.participant.connection_id,native);
    assert.equal(foreground.participant.role,'viewer');
    assert.equal(foreground.participant.microphone_live,false);
    assert.equal(foreground.session.native_instance_id,held.native_instance_id);
    assert.equal(foreground.session.connections[web]?.role,'viewer');
    assert.ok(!foreground.session.controller_connection_id);
    Object.assign(lifecycle,await recoveredNativeMedia('foreground'),{passed:true,new_viewer_without_control_or_microphone:true,existing_upstream_preserved:true});
    save();
    if(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted') {
      const restoredId=foreground.participant.connection_id;
      const permission=report.android_microphone_permission={passed:false};
      const granting=await api(route+'/controller/'+restoredId,'POST');
      assert.equal(granting.audio.microphone_enabled,true);
      assert.equal(granting.controller_connection_id,restoredId);
      await android.role(true);
      await android.denyMicrophonePermission(permission,save);
      const before=await api(route);
      assert.equal(before.controller_connection_id,restoredId);
      assert.equal(before.connections[restoredId].microphone_live,false);
      Object.assign(permission,{passed:true,controller_retained:true,server_microphone_off:true});
      save();

      const reconnect=report.android_network={passed:false};
      const expired=await android.withoutGuestNetwork(async()=>{
        const started=Date.now();
        const disconnected=await until(async()=>{
          const session=await api(route);
          return session.connections[restoredId]?.state!=='connected'&&!session.controller_connection_id?session:false;
        },'Android lease expires while guest is offline',45000);
        assert.ok(disconnected.control_epoch>before.control_epoch);
        assert.equal(disconnected.connections[web]?.state,'connected');
        assert.equal(disconnected.native_instance_id,before.native_instance_id);
        reconnect.disconnected_until_expiry_ms=Date.now()-started;save();
        return disconnected;
      });
      reconnect.guest_radios_restored=true;save();
      await android.role(false);
      const resumed=await until(async()=>{
        const session=await api(route);
        return session.connections[restoredId]?.state==='connected'?session:false;
      },'Original Android connection resumes after guest network recovery',30000);
      assert.equal(resumed.native_instance_id,expired.native_instance_id);
      assert.equal(resumed.connections[restoredId].role,'viewer');
      assert.equal(resumed.connections[restoredId].microphone_live,false);
      assert.ok(!resumed.controller_connection_id);
      Object.assign(reconnect,await recoveredNativeMedia('guest network recovery'),{passed:true,original_connection_resumed_as_viewer:true,microphone_disabled:true});
      save();

      // Older runtime artifacts predate device enrollment. Only exercise the
      // feature when both participants implement its credential protocol.
      const deviceId=resumed.connections[restoredId].device_id;
      if (deviceId) {
        const binding=report.exhibition_tablet={passed:false};
        assert.match(deviceId,/^[0-9a-f]{64}$/);
        const previous=await api('/stream-sessions/overview');
        assert.equal(previous.exhibition_device,'','Expected an isolated, unbound workstation');
        await api('/exhibition-device','PUT',{expected_device_id:'',session_id:sessionId,connection_id:restoredId});
        try {
          // The earlier denial test has finished. Simulate the one-time Android
          // permission granted at commissioning, then use only the saved bookmark.
          android.close();
          await until(async()=>!(await api(route)).connections[restoredId],'Bound tablet leaves',20000);
          await android.prepareExhibitColdStart();
          await android.reopenBookmark(true);
          const reopened=await until(async()=>{
            const session=await api(route);
            const pad=session.connections[session.controller_connection_id];
            return pad?.device_id===deviceId && pad.exhibition && pad.microphone_live ? {session,pad} : false;
          },'Bound controller opens microphone without a toolbar action',30000);
          assert.notEqual(reopened.pad.connection_id,restoredId);
          assert.equal(reopened.session.connections[web].role,'viewer');
          const playback=await android.mediaStatistics(35000);
          assert.equal(playback.sound,'off','Expected silent tablet playback on exhibit admission');
          Object.assign(binding,{passed:true,reopened_bookmark:true,new_exclusive_connection:true,automatic_live_microphone:true,tablet_playback_muted:true});
          save();
        } finally { await api('/exhibition-device','PUT',{expected_device_id:deviceId}); }
      }
    }
    state.passed=true;save();
  } finally {await api(route+'/controller','DELETE');}
}
module.exports={androidParticipant,verifyAndroidInput,verifyAndroidUpgrade};
