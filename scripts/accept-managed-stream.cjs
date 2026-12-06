// Manual multi-browser acceptance using real Orchestrator, gateway and an idle
// loopback Sunshine. Creates an isolated persistent test pairing and database;
// never replaces live services, existing pairings or system audio devices.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const https = require('node:https');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { startAudioProbe } = require('./lib/audio-probe.cjs');
const { verifiedUE5Build, listUE5Devices, startUE5Capture } = require('./lib/ue5-recorder.cjs');
const { exercisePhysicalMicrophone } = require('./lib/physical-microphone.cjs');
const { waitForPageCondition } = require('./lib/browser-condition.cjs');
const { engine, launchBrowser } = require('./lib/test-browser.cjs');
const root = path.resolve(__dirname, '..');
const argument = name => {
  const index = process.argv.indexOf(name);
  assert.ok(index > 0 && process.argv[index + 1], `Required argument: ${name}`);
  return path.resolve(process.argv[index + 1]);
};
const gatewayBinary = argument('--gateway');
const orchestratorBinary = argument('--orchestrator');
const runtimeConfig = argument('--runtime-config');
const managementLiveCLI = process.argv.includes('--management-live-cli') ? fs.realpathSync(argument('--management-live-cli')) : null;
const expectedControlCommit = process.argv.includes('--expected-control-commit') ? process.argv[process.argv.indexOf('--expected-control-commit')+1] : null;
if (managementLiveCLI) {
  const allowed = new Set(['--gateway','--orchestrator','--runtime-config','--scratch','--output-dir','--example','--web-assets','--tls-dir','--management-live-cli','--expected-control-commit','--clients','--hold-seconds']);
  assert.equal(process.platform, 'linux', 'Isolated management CLI mode requires Linux');
  assert.equal(engine, 'chromium', 'The existing management CLI uses Chrome');
  for (let i=2;i<process.argv.length;i+=2) assert.ok(allowed.has(process.argv[i]) && process.argv[i+1] && !process.argv[i+1].startsWith('--'), 'Management CLI mode cannot combine other acceptance cases');
  assert.ok(fs.lstatSync(managementLiveCLI).isFile(), 'Expected the real official CLI entry point');
  assert.match(expectedControlCommit ?? '', /^[a-f0-9]{40}$/);
  argument('--web-assets');
}
const webAssets = process.argv.includes('--web-assets') ? argument('--web-assets') : path.join(root, 'third_party/moonlight-web-stream/dist');
for (const file of ['stream.html', 'stream.js', 'index.html']) {
  assert.ok(fs.statSync(path.join(webAssets, file)).isFile(), `Missing built viewer asset: ${file}`);
}
const applicationExample = process.argv.includes('--example') ? argument('--example') : null;
const verifyInput = process.argv.includes('--verify-input');
const verifyNativeExit = process.argv.includes('--verify-native-exit');
const androidAudio = process.argv.includes('--android-audio');
const windowsAndroidAudio = androidAudio && process.platform === 'win32';
const webMicrophoneToAndroid = process.argv.includes('--web-microphone-to-android');
const hostedLinuxAndroidAudio = androidAudio && process.platform === 'linux'
  && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
assert.ok(!webMicrophoneToAndroid || ((windowsAndroidAudio || hostedLinuxAndroidAudio)
  && engine === 'chromium' && process.env.STREAM_KIT_GUEST_PLAYOUT_TOOL), 'Reverse microphone acceptance requires an owned Android playback fixture');
const androidSerial = process.argv.includes('--android-serial') ? process.argv[process.argv.indexOf('--android-serial')+1] : null;
const tlsDirectory = process.argv.includes('--tls-dir') ? argument('--tls-dir') : null;
const androidAdb = process.argv.includes('--android-adb') ? argument('--android-adb') : 'adb';
const androidUpgradeApk = process.argv.includes('--android-upgrade-apk') ? argument('--android-upgrade-apk') : null;
assert.ok(!androidUpgradeApk || (verifyInput && androidSerial && process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted'), 'Android upgrade acceptance is restricted to the hosted input fixture');
const exampleOutput = process.argv.includes('--example-output') ? process.argv[process.argv.indexOf('--example-output') + 1] : null;
assert.ok(!applicationExample || verifyInput || verifyNativeExit || managementLiveCLI || exampleOutput, 'Audio application acceptance requires an explicit example output device');
const numericOption = (name, fallback) => process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : fallback;
const clientCount = numericOption('--clients', 2);
const holdSeconds = numericOption('--hold-seconds', 5);
const expireClientLease = process.argv.includes('--expire-client-lease');
const programToneCount = Math.max(20, Math.ceil((clientCount*60+holdSeconds+30)/3));
const microphoneTest = process.argv.includes('--microphone-tone');
const microphoneSource = process.argv.includes('--microphone-source') ? process.argv[process.argv.indexOf('--microphone-source')+1] : 'file';
assert.ok(['file','generated','physical'].includes(microphoneSource), 'Microphone source must be file, generated or physical');
assert.ok(!microphoneTest || microphoneSource !== 'file' || engine === 'chromium', 'File-backed microphone acceptance requires Chromium');
const physicalLabel = process.argv.includes('--physical-device-label') ? process.argv[process.argv.indexOf('--physical-device-label')+1] : null;
assert.ok(microphoneSource!=='physical'||(microphoneTest&&physicalLabel&&!physicalLabel.startsWith('--')),'Physical microphone acceptance requires --microphone-tone and --physical-device-label REGEX');
if(physicalLabel)new RegExp(physicalLabel,'i');
const endpointOption = name => {
  if (!process.argv.includes(name)) return null;
  const value = process.argv[process.argv.indexOf(name)+1];
  assert.ok(value && !value.startsWith('--'), `Required endpoint ID: ${name}`);
  return value;
};
const targetRender = endpointOption('--target-render-device');
const targetCapture = endpointOption('--target-capture-device');
const targetProbe = process.argv.includes('--audio-probe') ? argument('--audio-probe') : null;
const targetRecording = !!(targetRender || targetCapture || targetProbe);
const verifyApplicationAudioDefault = process.argv.includes('--application-audio-default');
const observePulseTarget = process.argv.includes('--observe-pulse-target');
const ue5Editor=process.argv.includes('--ue5-editor')?argument('--ue5-editor'):null;
const ue5Project=process.argv.includes('--ue5-project')?argument('--ue5-project'):null;
assert.ok(!(ue5Editor||ue5Project)||(ue5Editor&&ue5Project&&targetRecording&&applicationExample&&microphoneSource!=='physical'),'UE5 observer requires both SDK paths and the generated/file microphone application recording case');
const ue5Build=ue5Project?verifiedUE5Build(ue5Project):null;
assert.ok(microphoneSource!=='physical'||targetRecording,'Physical microphone acceptance requires native target recording');
const remoteTarget = process.argv.includes('--remote-target');
assert.ok(!verifyApplicationAudioDefault || (applicationExample && targetRecording && !remoteTarget),
  'Application audio default acceptance needs an owned Example and a local recording pair');
assert.ok(!remoteTarget || targetRecording, 'Remote target requires explicit recording endpoints');
assert.ok(!targetRecording || (targetRender && targetCapture && targetProbe && (microphoneTest || androidAudio)), 'Target recording requires both explicit endpoint IDs, --audio-probe and an audio acceptance mode');
if (observePulseTarget) {
  assert.ok(process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' && /^unix:\/.+\/stream-kit-audio\.[^/]+\/native$/.test(process.env.PULSE_SERVER),
    'Pulse target observation requires the isolated CI audio server');
  assert.ok(microphoneTest && microphoneSource === 'file' && targetRecording && !remoteTarget && !ue5Build &&
    [targetRender, targetCapture].every(id => /^pulseaudio:[a-z0-9_]+$/.test(id)), 'Expected generated audio and explicit PulseAudio endpoints');
}
let virtualAudioIdentity = null;
if (process.argv.includes('--virtual-audio-identity')) {
  assert.ok(process.platform === 'win32' && targetRecording, 'Virtual audio acceptance requires Windows and explicit recording endpoints');
  const identityFile = argument('--virtual-audio-identity'), stat = fs.lstatSync(identityFile);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4096, 'Expected bounded regular virtual audio identity file');
  virtualAudioIdentity = JSON.parse(fs.readFileSync(identityFile, 'utf8'));
  assert.ok(virtualAudioIdentity && Object.keys(virtualAudioIdentity).sort().join(',') === 'product_id,serial,vendor_id', 'Expected explicit virtual audio identity and serial');
  assert.ok([virtualAudioIdentity.vendor_id, virtualAudioIdentity.product_id].every(id => Number.isInteger(id) && id >= 1 && id <= 65534), 'Invalid virtual audio VID/PID');
  assert.match(virtualAudioIdentity.serial, /^[A-Za-z0-9._@:+-]{1,126}$/, 'Invalid virtual audio serial');
}
const deleteActive = process.argv.includes('--delete-active');
const stopActive = process.argv.includes('--stop-active') || deleteActive;
assert.ok(!stopActive || applicationExample, 'Active native stop acceptance requires the owned example');
const microphoneFrequency = applicationExample ? 1499 : 997;
// Keep the reference capture in bounded memory. It does not replace the
// application recording assertion or leave PCM in the uploaded evidence.
function observePulseSource(source) {
  const { createToneMetrics } = require('./android/emulator-playout-observation.cjs');
  return new Promise(resolve => {
    execFile('timeout', ['--kill-after=1s', '2s', 'parec', '--raw', '--format=s16le', '--rate=48000',
      '--channels=1', '--latency-msec=20', '--device=' + source],
    { encoding: 'buffer', timeout: 4000, maxBuffer: 256 * 1024 }, (error, bytes) => {
      if (error && error.code !== 124) {
        resolve({ source, captured: false, exit: error.code ?? error.signal ?? 'unknown' });
        return;
      }
      const metrics = createToneMetrics(microphoneFrequency);
      metrics.consume(bytes);
      const { frames, windows } = metrics.result();
      resolve({ source, captured: frames >= 48000, frames, windows_with_tone: windows.filter(window => window.amplitude > 0.01).length });
    });
  });
}
const targetSwitch = process.argv.includes('--target-switch');
assert.ok(!(targetRecording && targetSwitch), 'Run local recording and disabled/upstream switching as separate acceptance cases');
assert.ok(!targetSwitch || microphoneTest, 'Target mode switching acceptance requires the microphone tone case');
const restartServices = process.argv.includes('--restart-services');
const applyManagedGateway = process.argv.includes('--apply-managed-gateway');
const applyManagedEncoder = process.argv.includes('--apply-managed-encoder');
const serviceControl = process.argv.includes('--service-control');
assert.ok(!serviceControl || (process.platform==='win32' && applicationExample && !applyManagedEncoder && !applyManagedGateway && !restartServices), 'SCM acceptance requires an isolated Windows application case');
const editVulkan = process.argv.includes('--edit-vulkan');
assert.ok(!editVulkan || (process.argv.includes('--edit-encoder-configuration') && !applyManagedEncoder), 'Vulkan editing requires an isolated configuration editing case');
assert.ok(!applyManagedEncoder||(process.argv.includes('--edit-encoder-configuration')&&applicationExample&&!applyManagedGateway&&!restartServices&&!targetRecording&&!targetSwitch&&!expireClientLease),'Managed encoder apply requires an isolated program/configuration acceptance case');
assert.ok(!applyManagedGateway || (process.argv.includes('--edit-gateway-configuration')&&!restartServices&&!microphoneTest&&!expireClientLease), 'Managed apply requires configuration editing and a separate recovery case');
assert.ok(!restartServices || !microphoneTest, 'Run recovery and microphone isolation as separate acceptance cases');
assert.ok(!microphoneTest || clientCount === 2, 'Microphone isolation acceptance uses two clients');
assert.ok(Number.isInteger(clientCount) && clientCount >= 2 && clientCount <= 20);
assert.ok(Number.isInteger(holdSeconds) && holdSeconds >= 0 && holdSeconds <= 86400);
assert.ok(!verifyInput || (['win32','linux'].includes(process.platform) && applicationExample && clientCount===2 && holdSeconds===0 && !microphoneTest && !restartServices && !applyManagedEncoder && !applyManagedGateway && !serviceControl), 'Input acceptance requires an isolated two-viewer native application case without other acceptance modes');
assert.ok(!androidSerial || ((verifyInput || androidAudio) && tlsDirectory), 'Android acceptance requires trusted native HTTPS and an explicit mode');
assert.ok(!androidAudio || (androidSerial && !verifyInput && !microphoneTest && targetRecording && applicationExample && holdSeconds === 0 && clientCount === 2 && ['linux','win32'].includes(process.platform) && !restartServices && !serviceControl && !targetSwitch && !remoteTarget && !stopActive && !applyManagedEncoder && !applyManagedGateway && !expireClientLease && !ue5Build && !process.argv.includes('--edit-gateway-configuration') && !process.argv.includes('--edit-encoder-configuration')), 'Android audio requires an isolated native target/recorder, two clients, and no other input, microphone, configuration or recovery case');
if (windowsAndroidAudio) {
  assert.equal(androidSerial, 'emulator-5582');
  assert.equal(engine, 'chromium');
  assert.equal(execFileSync(androidAdb, ['-s',androidSerial,'emu','avd','name'], {
    encoding:'utf8', timeout:3000, windowsHide:true,
  }).split(/\r?\n/)[0].trim(), 'StreamKit_AudioFixture');
}
assert.ok(!verifyNativeExit || (process.platform === 'linux' && applicationExample && !verifyInput && !androidSerial && !microphoneTest && !targetRecording && !restartServices && !serviceControl && !targetSwitch && !remoteTarget && !stopActive && !applyManagedEncoder && !applyManagedGateway && !expireClientLease && !ue5Build && clientCount === 2 && holdSeconds === 0 && !process.argv.includes('--edit-gateway-configuration') && !process.argv.includes('--edit-encoder-configuration')), 'Native exit requires an isolated Linux X11 target, two real Web viewers, and no other acceptance modes');
assert.ok(!managementLiveCLI || (applicationExample && tlsDirectory && clientCount===2 && holdSeconds===0), 'Management CLI mode requires its owned X11 application, trusted TLS, two viewers and no hold test');
assert.ok(programToneCount<=30000,'Example tone budget must cover startup and the full hold interval');
const scratch = process.argv.includes('--scratch') ? argument('--scratch') : path.join(root, '.local/managed-acceptance');
const output = process.argv.includes('--output-dir') ? argument('--output-dir') : path.join(root, 'artifacts/managed-acceptance', new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(scratch, { recursive: true });
fs.mkdirSync(output, { recursive: true });
const result = { passed: false, status: 'running', browser_engine: engine, clients: clientCount, hold_seconds: holdSeconds,
  started_at: new Date().toISOString(), scope: microphoneTest
    ? 'Synthetic browser audio, real Opus uplink/mix/downlink and control revocation; capture source is recorded separately. No physical microphone, permission prompt or target recording acceptance.'
    : restartServices ? 'Real browser recovery across forced termination/restart of the isolated gateway and control processes; same ports/data, no page reload or host input. Not a network partition or long outage test.'
    : 'Real browser Desktop streams through isolated control and media services; no host input or microphone capture.' };
const save = () => fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
if (applicationExample) {
  result.scope = 'Source-built application capture through native Sunshine, shared gateway and real browsers, including program tone and scoped stop. No physical microphone, target recording or Linux capture claim.';
  if (!verifyInput && !verifyNativeExit && !managementLiveCLI) result.program_tone_count = programToneCount;
}
if (verifyInput) result.scope = 'Actual Web keyboard/pointer input into the owned native Example and transfer/revocation; no repeated audio or stability acceptance, no Android claim.';
if (verifyNativeExit) result.scope = 'Verified owned X11 window exits normally while real Web viewers are connected; native instance observation, generation termination and unexpired credential revocation. No Android/input/audio or fault-injection matrix.';
if (managementLiveCLI) result.scope = 'Existing playwright-cli management acceptance against isolated verified Linux services and production SPA; no local Windows deployment, Android, input, audio or stability acceptance.';
if (androidSerial) result.scope = 'Actual published Android/Web input into an isolated native target over trusted HTTPS; no repeated audio/stability or physical-device claim.';
if (targetRecording) result.scope = 'Real browser test microphone uplink, shared broadcast and explicit target input recording with authorization/revocation checks requested; completion is recorded separately. No UE5, physical microphone or Linux capture claim.';
if (androidAudio) result.scope = 'Published Android default microphone via official emulator input injection, isolated native playout and target recording, real Web observer and runtime authorization/revocation; synthetic source, not physical speech';
if (webMicrophoneToAndroid) result.scope = 'Browser microphone capture to native target and signed Android viewer playback through the shared renderer; file-backed signal and actual control grant/revocation';
if(ue5Build)result.scope='Browser-generated/file test microphone through the product route, shared audience broadcast and actual UE5 native recording, including authorization/revocation. No physical microphone, human speech or business UE project claim.';
if(microphoneSource==='physical')result.scope='Physical browser microphone uplink, native target input recording, simultaneous program/audio broadcast and authority rejection requested; completion is recorded separately. No UE5, WAN or permission-prompt claim.';
save();
const children = [];
let browser;
let android;
let cleanupRenderer;
let cleanupManagedGateway;
let cleanupManagedEncoder;
let audioProbe;
let service;
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function port() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
function launch(binary, args, name) {
  const log = fs.openSync(path.join(output, `${name}.log`), 'w');
  const child = spawn(binary, args, { cwd: scratch, windowsHide: true,
    stdio: ['ignore', log, log], env: { ...process.env, WEBRTC_ICE_SERVER_COUNT: '0' } });
  fs.closeSync(log);
  const record = { child, exited: once(child, 'exit'), expectedExit: false };
  children.push(record);
  return record;
}
async function stopProcess(record) {
  record.expectedExit = true;
  if (record.child.exitCode === null) record.child.kill();
  await record.exited;
}
async function ready(url, attempts=100) {
  for (let i = 0; i < attempts; i++) {
    assert.ok(children.every(({ child, expectedExit }) => expectedExit || child.exitCode === null), 'Test process exited during startup');
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return; } catch {}
    await delay(100);
  }
  throw new Error(`Readiness failed: ${new URL(url).pathname}`);
}
async function json(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  assert.ok(response.ok, `${options.method || 'GET'} ${new URL(url).pathname}: ${response.status}`);
  return response.status === 204 ? null : response.json();
}
async function measureReceivedTone(page, frequency = 997) {
  return page.evaluate(async frequency => {
    const audioTrack = window.__acceptancePeers.at(-1)?.getReceivers().find(r => r.track.kind === 'audio')?.track;
    if(!audioTrack)throw new Error('Current peer has no received audio track');
    if(window.__toneProbe&&(window.__toneProbe.track!==audioTrack||window.__toneProbe.context.state==='closed')) {
      if(window.__toneProbe.context.state!=='closed')await window.__toneProbe.context.close();
      window.__toneProbe=null;
    }
    if (!window.__toneProbe) {
      const context = new AudioContext(); await context.resume();
      const source = context.createMediaStreamSource(new MediaStream([audioTrack]));
      const analyser = context.createAnalyser(); analyser.fftSize = 4096; analyser.smoothingTimeConstant = 0;
      const mute = context.createGain(); mute.gain.value = 0;
      source.connect(analyser); analyser.connect(mute); mute.connect(context.destination);
      window.__toneProbe = { context, source, analyser, mute, track:audioTrack };
    }
    const { analyser, context } = window.__toneProbe;
    const bins = new Float32Array(analyser.frequencyBinCount);
    const index = Math.round(frequency * analyser.fftSize / context.sampleRate), values = [];
    for (let i = 0; i < 16; i++) {
      analyser.getFloatFrequencyData(bins);
      values.push(Math.max(-140, ...bins.slice(index - 2, index + 3)));
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    values.sort((a,b) => a-b); return values[Math.floor(values.length / 2)];
  }, frequency);
}
// Isolated synthetic Example only. Measure decoded track content independently
// of the realtime Web Audio graph and keep only scalar results.
async function measureRecordedTone(page, frequency) {
  return page.evaluate(async frequency => {
    const track = window.__acceptancePeers.at(-1)?.getReceivers().find(receiver => receiver.track.kind === 'audio')?.track;
    const mimeType = 'audio/webm;codecs=opus';
    if (!track || !globalThis.MediaRecorder?.isTypeSupported(mimeType)) return { supported: false };
    const recorder = new MediaRecorder(new MediaStream([track]), { mimeType });
    const recording = await new Promise((resolve, reject) => {
      const watchdog = setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
        reject(Error('Recording timed out'));
      }, 4000);
      const stop = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 1200);
      const finish = () => { clearTimeout(watchdog); clearTimeout(stop); };
      recorder.addEventListener('dataavailable', event => { finish(); resolve(event.data); }, { once: true });
      recorder.addEventListener('error', event => { finish(); reject(event.error); }, { once: true });
      recorder.start();
    });
    if (!recording.size || recording.size > 256 * 1024) throw Error('Unexpected recording size');
    const decode = new OfflineAudioContext(1, 1, 48000);
    const pcm = await decode.decodeAudioData(await recording.arrayBuffer());
    let amplitude = 0;
    for (let channel = 0; channel < pcm.numberOfChannels; channel++) {
      let sine = 0, cosine = 0;
      const samples = pcm.getChannelData(channel);
      for (let index = 0; index < samples.length; index++) {
        const angle = index * 2 * Math.PI * frequency / pcm.sampleRate;
        sine += samples[index] * Math.sin(angle);
        cosine += samples[index] * Math.cos(angle);
      }
      amplitude = Math.max(amplitude, 2 * Math.hypot(sine, cosine) / samples.length);
    }
    return { supported: true, frames: pcm.length, sample_rate: pcm.sampleRate, tone_amplitude: amplitude };
  }, frequency);
}
async function measureViewerTone(page, frequency = 997) {
  if (!observePulseTarget) return measureReceivedTone(page, frequency);
  const sample = await measureRecordedTone(page, frequency);
  assert.ok(sample.supported && sample.frames >= sample.sample_rate * 0.75, 'Expected at least 750 ms of decoded viewer audio');
  return Math.max(-140, 20 * Math.log10(sample.tone_amplitude));
}
async function main() {
  const runtime = JSON.parse(fs.readFileSync(runtimeConfig, 'utf8'));
  const sun = runtime.sunshine_api;
  assert.equal(new URL(sun.base_url).hostname, '127.0.0.1', 'Acceptance is restricted to local Sunshine');
  const infoURL = sun.server_info_url || 'http://127.0.0.1:47989/serverinfo';
  assert.equal(new URL(infoURL).hostname, '127.0.0.1');
  async function checkIdleEncoder(){
    const info = await (await fetch(infoURL, { signal: AbortSignal.timeout(3000) })).text();
    assert.match(info, /<state>SUNSHINE_SERVER_FREE<\/state>/, 'Do not interrupt an active Sunshine stream');
    assert.match(info, /<currentgame>0<\/currentgame>/, 'Do not switch an existing rendering application');
  }
  if(!applyManagedEncoder&&!serviceControl)await checkIdleEncoder();
  const sunshine = (resource, body, csrf) => new Promise((resolve, reject) => {
    const encoded = body === undefined ? null : JSON.stringify(body);
    const request = https.request(new URL(resource, sun.base_url), {
      rejectUnauthorized: sun.verify_ssl !== false, method: encoded ? 'POST' : 'GET', timeout: 10000,
      headers: { Authorization: 'Basic ' + Buffer.from(`${sun.username}:${sun.password}`).toString('base64'),
        ...(encoded ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(encoded) } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
    }, response => {
      let data = '';
      response.on('data', chunk => { data += chunk; });
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`Sunshine ${resource}: ${response.statusCode}`));
        try { resolve(JSON.parse(data)); } catch { reject(new Error(`Invalid Sunshine response: ${resource}`)); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Sunshine request timed out')));
    request.on('error', reject);
    request.end(encoded);
  });
  const credentialsFile = path.join(scratch, 'credentials.json');
  if (!fs.existsSync(credentialsFile)) fs.writeFileSync(credentialsFile, JSON.stringify({
    username: 'acceptance-admin', password: crypto.randomBytes(32).toString('base64url'),
  }));
  const credentials = JSON.parse(fs.readFileSync(credentialsFile));
  const gatewayPort = await port(), controlPort = await port();
  const scheme=tlsDirectory?'https':'http';
  const gateway = `${scheme}://127.0.0.1:${gatewayPort}`, control = `${scheme}://127.0.0.1:${controlPort}`;
  const secret = crypto.randomBytes(32).toString('hex');
  const gatewayConfigFile = path.join(scratch, 'gateway-config.json');
  const config = JSON.parse(execFileSync(gatewayBinary, ['--config-path', path.join(scratch, 'defaults.json'), 'config', 'print'], { encoding: 'utf8', windowsHide: true }));
  config.web_server = { ...config.web_server, bind_address: `127.0.0.1:${gatewayPort}`, url_path_prefix: '', certificate: null,
    first_login_create_admin: true, session_cookie_secure: false, media_ticket_secret: secret, control_plane_url: control };
  if(tlsDirectory){config.web_server.certificate={certificate_pem:path.join(tlsDirectory,'server.crt'),private_key_pem:path.join(tlsDirectory,'server.key')};config.web_server.session_cookie_secure=true;}
  config.data_storage.path = path.join(scratch, 'gateway-data.json');
  config.webrtc.ice_servers = [];
  config.local_audio_targets = [];
  config.virtual_audio = remoteTarget ? null : virtualAudioIdentity;
  fs.writeFileSync(gatewayConfigFile, JSON.stringify(config));
  if (virtualAudioIdentity) result.virtual_audio = {identity:virtualAudioIdentity, owner:remoteTarget?'receiver':'gateway', scope:'explicit local acceptance identity, not a release allocation'};
  fs.cpSync(webAssets, path.join(scratch, 'dist'), { recursive: true });
  fs.cpSync(path.join(scratch, 'dist'), path.join(scratch, 'static'), { recursive: true });
  result.web_assets_source = webAssets;
  result.web_assets_sha256 = Object.fromEntries(fs.readdirSync(path.join(scratch, 'dist'))
    .filter(name => /\.(js|wasm|html)$/.test(name)).map(name => [name, sha(path.join(scratch, 'dist', name))]));
  const controlConfig = { server: { bind_address: `127.0.0.1:${controlPort}`, ...credentials,
    jwt_secret: crypto.randomBytes(32).toString('hex'), media_ticket_secret: secret, cors_origins: [gateway] },
    components: {}, moonlight_web: { base_url: gateway, public_url: gateway, ...credentials },
    storage: { apps_dir: './apps', temp_dir: './temp', db_path: './control.db', max_upload_size_bytes: 10485760,
      max_extract_size_bytes: 10485760, max_file_count: 1000 },
    process: { monitor_interval_seconds: 2, graceful_shutdown_timeout_seconds: 5 },
    log: { level: 'info', file: { enabled: false }, access_log: { enabled: false } } };
  if (tlsDirectory) {
    controlConfig.server.tls_cert = path.join(tlsDirectory,'server.crt');
    controlConfig.server.tls_key = path.join(tlsDirectory,'server.key');
    if (windowsAndroidAudio) {
      controlConfig.server.lan_tls = {
        ca_cert: path.join(tlsDirectory,'ca.crt'),
        ca_key: path.join(tlsDirectory,'ca.key'),
        hosts: ['127.0.0.1','10.0.2.2','localhost'], auto_detect: false,
      };
    }
  }
  if(androidSerial)controlConfig.moonlight_web.public_url=`https://10.0.2.2:${gatewayPort}`;
  const controlConfigFile = path.join(scratch, 'control', 'config.json');
  if (remoteTarget) {
    const targetPort = await port(), targetSecret = crypto.randomBytes(32).toString('hex');
    const targetURL = `http://127.0.0.1:${targetPort}`;
    const receiver = structuredClone(config);
    receiver.virtual_audio = virtualAudioIdentity;
    receiver.web_server.bind_address = `127.0.0.1:${targetPort}`;
    receiver.web_server.media_ticket_secret = targetSecret;
    receiver.web_server.first_login_create_admin = false;
    receiver.data_storage.path = path.join(scratch, 'receiver-data.json');
    const receiverConfig = path.join(scratch, 'receiver-config.json');
    fs.writeFileSync(receiverConfig, JSON.stringify(receiver));
    controlConfig.render_nodes = {'recording-target': {name:'Recording target',base_url:targetURL,control_secret:targetSecret}};
    launch(gatewayBinary, ['--config-path', receiverConfig, 'run'], 'receiver');
    await ready(targetURL + '/config.js');
    result.remote_target = {node_id:'recording-target',transport:'loopback WebSocket between separate native gateway processes',binary_sha256:sha(gatewayBinary)};
  }
  fs.mkdirSync(path.dirname(controlConfigFile),{recursive:true});
  if(managementLiveCLI){
    const managementAssets=path.join(path.dirname(orchestratorBinary),'dist');
    assert.ok(fs.statSync(path.join(managementAssets,'index.html')).isFile(),'Runtime management SPA is missing');
    result.management_assets_source=managementAssets;
    result.management_assets_sha256=Object.fromEntries(fs.readdirSync(path.join(managementAssets,'assets')).map(name=>[name,sha(path.join(managementAssets,'assets',name))]));
  }
  if(process.argv.includes('--edit-gateway-configuration')||process.argv.includes('--edit-encoder-configuration')) {
    fs.cpSync(path.join(root,'orchestrator/web/dist'),path.join(scratch,'control/dist'),{recursive:true});
    result.management_assets_sha256=Object.fromEntries(fs.readdirSync(path.join(scratch,'control/dist/assets')).map(name=>[name,sha(path.join(scratch,'control/dist/assets',name))]));
  }
  if (applicationExample) controlConfig.sunshine_api = sun;
  if(applyManagedEncoder){
    const owned=runtime.managed_encoder;
    assert.ok(owned,'Managed encoder requires source wrapper ownership');
    assert.equal(path.resolve(owned.working_dir),path.dirname(scratch));
    assert.equal(path.resolve(owned.config_file),path.join(path.dirname(scratch),'sunshine.conf'));
    assert.ok(path.basename(owned.working_dir).startsWith('source-stream-'));
    controlConfig.components.sunshine={exe_path:owned.exe_path,args:`"${owned.config_file}" "sunshine_name=StreamKit startup override"`,working_dir:owned.working_dir,auto_start:true};
  }
  if(applyManagedGateway)controlConfig.components.web_server={exe_path:gatewayBinary,args:`--config-path "${gatewayConfigFile}" run`,preflight_args:`--config-path "${gatewayConfigFile}" config check`,working_dir:scratch,auto_start:true,env:{WEBRTC_ICE_SERVER_COUNT:'0'}};
  if(serviceControl){
    const {interactiveIdentity}=require('./lib/windows-service.cjs');
    const identity=interactiveIdentity();
    assert.ok(identity.session>0 && identity.sid.startsWith('S-1-5-21-'));
    const owned=runtime.managed_encoder;
    assert.ok(owned && path.resolve(owned.working_dir)===path.dirname(scratch),'Expected source wrapper encoder ownership');
    const shared={windows_session_id:identity.session,windows_user_sid:identity.sid,auto_start:true};
    controlConfig.components.sunshine={...shared,exe_path:owned.exe_path,args:`"${owned.config_file}"`,working_dir:owned.working_dir};
    controlConfig.components.web_server={...shared,exe_path:gatewayBinary,args:`--config-path "${gatewayConfigFile}" run`,preflight_args:`--config-path "${gatewayConfigFile}" config check`,working_dir:scratch,env:{WEBRTC_ICE_SERVER_COUNT:'0'}};
    controlConfig.log.file={enabled:true,path:path.join(scratch,'service-control.log'),max_size_mb:10,max_backups:1,max_age_days:1};
    result.render_session=identity.session;
  }
  fs.writeFileSync(controlConfigFile, JSON.stringify(controlConfig));
  let gatewayProcess = (applyManagedGateway||serviceControl)?null:launch(gatewayBinary, ['--config-path', gatewayConfigFile, 'run'], 'gateway');
  let controlProcess;
  if(serviceControl){service=await require('./lib/windows-service.cjs').startService(orchestratorBinary,controlConfigFile,scratch);result.service_control=service.ready;save();}
  else controlProcess = launch(orchestratorBinary, ['--config', controlConfigFile], 'orchestrator');
  if(applyManagedEncoder||serviceControl)cleanupManagedEncoder=async()=>{
    const login=await json(control+'/api/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials)});
    const headers={Authorization:'Bearer '+login.data.token};
    await json(control+'/api/v1/components/sunshine/stop',{method:'POST',headers});
    assert.equal((await json(control+'/api/v1/components/sunshine',{headers})).data.pid,0);
    result.managed_encoder_stopped=true;
  };
  if(applyManagedGateway||serviceControl)cleanupManagedGateway=async()=>{
    const login=await json(control+'/api/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials)});
    const headers={Authorization:'Bearer '+login.data.token};
    await json(control+'/api/v1/components/web_server/stop',{method:'POST',headers});
    const stopped=await json(control+'/api/v1/components/web_server',{headers});
    assert.equal(stopped.data.pid,0,'Managed gateway must exit before its owner is stopped');
    result.managed_gateway_stopped=true;
  };
  await ready(gateway + '/config.js');
  await ready(control + '/api/v1/health');
  if (expectedControlCommit) {
    assert.match(expectedControlCommit,/^[a-f0-9]{40}$/);
    result.observed_control_commit=(await json(control + '/api/v1/health')).data.commit;
    assert.equal(result.observed_control_commit,expectedControlCommit);
    save();
  }
  if(applyManagedEncoder||serviceControl){await ready(infoURL,300);await checkIdleEncoder();}
  async function gatewayLogin() {
    const response = await fetch(gateway + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: credentials.username, password: credentials.password }) });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  let cookie = await gatewayLogin();
  const native = (resource, method = 'GET', body) => json(gateway + '/api' + resource, {
    method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if(androidSerial || managementLiveCLI){
    // Use the ordinary saved server profile for native/CLI subscribers as well
    // as direct Web viewers; keep this software-only isolated renderer at 720p30.
    const {id}=await native('/role/default');
    const {role}=await native(`/role?id=${id}`);
    const settings={...role.default_settings,videoSize:'720p',fps:30,bitrate:8000,videoCodec:'h264'};
    const changed=await fetch(gateway+'/api/role',{method:'PATCH',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({id,ty:role.ty,default_settings:settings})});
    assert.equal(changed.status,200,'Cannot configure isolated media profile');
    assert.deepEqual((await native(`/role?id=${id}`)).role.default_settings,settings);
    result[managementLiveCLI?'management_media_profile':'input_media_profile']={videoSize:'720p',fps:30,bitrate:8000,videoCodec:'h264'};save();
  }
  const known = await fetch(gateway + '/api/hosts', { headers: { Cookie: cookie } });
  assert.equal(known.status, 200);
  let host = JSON.parse((await known.text()).split('\n')[0]).hosts[0];
  if (!host) host = (await native('/host', 'POST', { address: '127.0.0.1', http_port: Number(new URL(infoURL).port) })).host;
  if ((await native(`/host?host_id=${host.host_id}`)).host.paired !== 'Paired') {
    const previous = new Set(((await sunshine('/api/pin')).pairings || []).map(p => p.id));
    const csrf = (await sunshine('/api/csrf-token')).csrf_token;
    const pair = await fetch(gateway + '/api/pair', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ host_id: host.host_id }), signal: AbortSignal.timeout(60000) });
    assert.equal(pair.status, 200);
    let pending = '', completed = false;
    const decoder = new TextDecoder();
    for await (const chunk of pair.body) {
      pending += decoder.decode(chunk, { stream: true });
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.Pin) {
          let candidates = [];
          for (let i = 0; i < 200; i++) {
            candidates = ((await sunshine('/api/pin')).pairings || []).filter(p => !previous.has(p.id));
            if (candidates.length) break;
            await delay(150);
          }
          assert.equal(candidates.length, 1, 'Refuse ambiguous pairing requests');
          await sunshine('/api/pin', { pairing_id: candidates[0].id, pin: event.Pin, name: 'StreamKit isolated acceptance' }, csrf);
        }
        if (event.Paired) completed = true;
        assert.ok(event !== 'PairError' && !event.PairError, 'Isolated pairing failed');
      }
    }
    assert.ok(completed, 'Pairing did not complete');
  }
  const signIn = () => json(control + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(credentials) });
  let login = await signIn();
  const api = async (resource, method = 'GET', body) => {
    const expires = Date.parse(login.data.expires_at);
    assert.ok(Number.isFinite(expires),'Administrator login must declare its expiry');
    // Renew the test operator before expiry without replaying any mutation.
    if(expires-Date.now()<60000)login=await signIn();
    return json(control + '/api/v1' + resource, { method,
      headers: { Authorization: 'Bearer ' + login.data.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(r => r.data);
  };
  let ownedApp;
  if (applicationExample) {
    if (!verifyInput && !verifyNativeExit && !managementLiveCLI) assert.ok(!exampleOutput.includes('"') && !/[\r\n]/.test(exampleOutput), 'Invalid output device name');
    ownedApp = await api('/apps/local', 'POST', { name: 'Source capture acceptance', exe_path: applicationExample,
      capture_mode: 'application', args: verifyInput || verifyNativeExit || managementLiveCLI ? '--input-events -fullscreen' : `"--tone-output=${exampleOutput}" --tone-count=${programToneCount}` });
    assert.equal(ownedApp.status, 'ready');
    assert.ok(ownedApp.sunshine_app_id > 0);
    result.application = { id: ownedApp.id, native_id: ownedApp.sunshine_app_id, capture_mode: ownedApp.capture_mode, example_sha256: sha(applicationExample) };
    if (verifyApplicationAudioDefault) {
      const target = {mode: 'local', render_device_id: targetRender, capture_device_id: targetCapture};
      await api(`/apps/${ownedApp.id}`, 'PUT', {default_audio_target: target});
      const saved = await api(`/apps/${ownedApp.id}`);
      assert.deepEqual(saved.default_audio_target, target, 'Application audio endpoints must persist before launch');
    }
  }
  const desktop = (await native(`/apps?host_id=${host.host_id}`)).apps.find(app => ownedApp ? app.app_id === ownedApp.sunshine_app_id : app.title === 'Desktop');
  assert.ok(desktop, 'The selected native application must be visible in the gateway');
  cleanupRenderer = async () => {
    const finalInfo = await (await fetch(infoURL, { signal: AbortSignal.timeout(3000) })).text();
    if (/<currentgame>0<\/currentgame>/.test(finalInfo)) { result.sunshine_restored_idle = true; return; }
    // The run began idle and selected only this application's native identity.
    // Refuse to cancel if another rendering application has since been selected.
    assert.match(finalInfo, new RegExp(`<currentgame>${desktop.app_id}</currentgame>`));
    if (ownedApp) {
      const active = await sunshine('/api/stream-kit/runtime');
      assert.equal(active.app_id, ownedApp.id);
      await api(`/apps/${ownedApp.id}/stop`, 'POST');
      result.scoped_stop = { app_id: active.app_id, instance_id: active.instance_id, acknowledged: true };
    } else await native('/host/cancel', 'POST', { host_id: host.host_id });
    for (let i = 0; i < 30; i++) {
      const restored = await (await fetch(infoURL, { signal: AbortSignal.timeout(3000) })).text();
      if (/<currentgame>0<\/currentgame>/.test(restored)) { result.sunshine_restored_idle = true; return; }
      await delay(200);
    }
    throw new Error('Sunshine did not return to its initial idle state');
  };
  if (managementLiveCLI) {
    // Register only the permanent entry. The existing CLI owns all launch,
    // admission, viewer and UI assertions; no browser is opened by this harness.
    const watch = await api(`/apps/${ownedApp.id}/watch-link`, 'POST');
    assert.equal(watch.enabled, true);
    const stateFile=path.join(scratch,'management-cli-storage-state.json');
    const privateConfig=path.join(scratch,'management-cli-private.json');
    const cliOutput=path.join(output,'management-live');
    assert.ok(!fs.existsSync(cliOutput),'Management CLI evidence must be new');
    fs.writeFileSync(stateFile,JSON.stringify({cookies:[],origins:[{origin:control,localStorage:[{name:'auth_token',value:login.data.token}]}]}),{mode:0o600});
    fs.writeFileSync(privateConfig,JSON.stringify({base:control,ca_cert:path.join(tlsDirectory,'ca.crt'),auth_storage_state:stateFile,playwright_cli:managementLiveCLI,owned_example:true,example_app_id:ownedApp.id,expected_control_commit:expectedControlCommit,candidate_args:'',output:cliOutput}),{mode:0o600});
    const cli=launch(process.execPath,[path.join(__dirname,'accept-management-live.cjs'),'--config',privateConfig,'--execute'],'management-live-runner');
    const [code]=await cli.exited;
    const reportFile=path.join(cliOutput,'result.json');
    if(fs.existsSync(reportFile))result.management_live=JSON.parse(fs.readFileSync(reportFile,'utf8'));
    save();
    assert.equal(code,0,'Real management CLI acceptance failed; inspect its sanitized evidence');
    assert.equal(result.management_live?.passed,true);
    assert.equal(result.management_live.expected_control_commit,expectedControlCommit);
    assert.equal(result.management_live.example_app_id,ownedApp.id);
    result.gateway_sha256=sha(gatewayBinary);
    result.orchestrator_sha256=sha(orchestratorBinary);
    result.passed=true;
    return; // Common renderer/process cleanup remains the only cleanup owner.
  }
  const invite = await api('/stream-invitations', 'POST', { host_id: host.host_id, app_id: desktop.app_id });
  if(androidSerial){
    const watch=await api(`/apps/${ownedApp.id}/watch-link`,'POST');assert.ok(watch.enabled);
    const acceptance = require('./lib/android-input-acceptance.cjs');
    android=acceptance.androidParticipant({adb:androidAdb,serial:androidSerial,report:result,save});
    await android.connect(new URL(watch.path,`https://10.0.2.2:${controlPort}`).href);
    if (androidUpgradeApk) await acceptance.verifyAndroidUpgrade({android,api,sessionId:invite.session_id,report:result,save,apk:androidUpgradeApk});
  }
  if (targetRecording) {
    audioProbe=startAudioProbe(targetProbe);
    let catalog=await audioProbe.command('devices');
    // HTTP readiness can precede Windows audio endpoint enumeration. Wait only
    // for the exact requested pair, never substitute the system default device.
    if (virtualAudioIdentity) {
      const deadline=Date.now()+20000;
      while (Date.now()<deadline && (catalog.error || !catalog.data.devices.some(d=>d.id===targetCapture&&d.input) || !catalog.data.devices.some(d=>d.id===targetRender&&d.output))) {
        await delay(200);
        catalog=await audioProbe.command('devices');
      }
    }
    assert.ok(!catalog.error && catalog.data.devices.some(d=>d.id===targetCapture&&d.input), 'Explicit target capture endpoint is unavailable');
    assert.ok(catalog.data.devices.some(d=>d.id===targetRender&&d.output), 'Explicit target render endpoint is unavailable');
    const session=await api(`/stream-sessions/${invite.session_id}`);
    if (verifyApplicationAudioDefault) {
      const target = session.audio.target;
      assert.equal(target.mode, 'local');
      assert.equal(target.render_device_id, targetRender);
      assert.equal(target.capture_device_id, targetCapture);
      result.application.inherited_audio_target = true;
    } else {
      await api(`/stream-sessions/${invite.session_id}/audio-target`,'PATCH',{
        expected_epoch:session.audio.target.epoch,target:{mode:remoteTarget?'remote':'local',...(remoteTarget?{node_id:'recording-target'}:{}),render_device_id:targetRender,capture_device_id:targetCapture}
      });
    }
    result.target_recording={render_device_id:targetRender,capture_device_id:targetCapture,probe_sha256:sha(targetProbe),measurements:{},passed:false};
    if(ue5Build){
      const catalog=await listUE5Devices({editor:ue5Editor,project:ue5Project,resultFile:path.join(output,'ue5-catalog.json'),logFile:path.join(output,'ue5-catalog.log')});
      const selected=catalog.devices.filter(d=>d.id===targetCapture.replace(/^wasapi:/,''));
      assert.equal(selected.length,1,'Target input must match exactly one UE5 native capture ID');
      result.ue5_recording={passed:false,scope:'Browser-generated microphone tone through the product route into actual UE5 AudioCaptureCore; not physical or human speech',module_sha256:ue5Build.module_sha256,source_files:ue5Build.source_files,selected_device:selected[0]};
      save();
    }
  }
  if (microphoneTest || androidAudio) await api(`/stream-sessions/${invite.session_id}/audio`, 'PATCH', {
    expected_audio: (await api(`/stream-sessions/${invite.session_id}`)).audio,
    program_gain_db: applicationExample ? 0 : -60, microphone_gain_db: 0, microphone_enabled: true,
    broadcast_controller_microphone: true, controller_monitor: false,
  });
  const browserArgs = ['--autoplay-policy=no-user-gesture-required'];
  if (windowsAndroidAudio) {
    // Chromium is an isolated observer. Pin only this run's new loopback
    // certificate without changing Windows trust. Android verifies its CA.
    const leaf = new crypto.X509Certificate(fs.readFileSync(path.join(tlsDirectory,'server.crt')));
    const ca = new crypto.X509Certificate(fs.readFileSync(path.join(tlsDirectory,'ca.crt')));
    assert.ok(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
    assert.ok(leaf.checkIP('127.0.0.1') && leaf.checkIP('10.0.2.2'));
    const spki = leaf.publicKey.export({format:'der',type:'spki'});
    browserArgs.push('--ignore-certificate-errors-spki-list=' + crypto.createHash('sha256').update(spki).digest('base64'));
    result.web_tls = 'Scoped per-run loopback leaf pin; host and product certificate policies unchanged';
  }
  if ((microphoneTest && microphoneSource === 'file') || webMicrophoneToAndroid) {
    const rate = 48000, samples = rate * 10;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(0.2 * 32767 * Math.sin(2 * Math.PI * microphoneFrequency * i / rate)), 44 + i * 2);
    const toneFile = path.join(scratch, `microphone-${microphoneFrequency}hz.wav`);
    fs.writeFileSync(toneFile, wav);
    browserArgs.push('--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${toneFile}`);
  }
  browser = await launchBrowser({ args: browserArgs, firefoxUserPrefs: { 'media.autoplay.default': 0 } });
  result.browser = browser.version();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  if (verifyInput) await context.addInitScript(() => {
    window.__recordInputReplay=false; window.__inputReplay=[];
    window.__inputReplayQueue=[]; window.__inputReplaySent=0;
    const original=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data) {
      if(this.label==='moonlight.control.keysCompact') {
        const bytes=data instanceof ArrayBuffer?new Uint8Array(data):ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength):null;
        if(window.__recordInputReplay && bytes && window.__inputReplay.length<200)window.__inputReplay.push(Array.from(bytes));
        if(window.__inputReplayQueue.length) {
          if(this.readyState!=='open' || bytes?.length!==38)throw Error('Expected open WebState channel');
          // Keep the fresh sequence/header generated by the real transport.
          // Reusing an old sequence could make a denial result vacuous.
          const next=bytes.slice(); next.set(window.__inputReplayQueue.shift(),6);
          original.call(this,next); window.__inputReplaySent++; return;
        }
      }
      return original.call(this,data);
    };
  });
  if((microphoneTest&&microphoneSource!=='generated')||webMicrophoneToAndroid)await context.grantPermissions(['microphone'],{origin:gateway});
  const capabilityPage = await context.newPage();
  // MediaDevices is origin-bound and absent on about:blank. Use a real local
  // gateway document without weakening secure-context/browser permission rules.
  if(microphoneSource==='physical')await capabilityPage.goto(`${gateway}/config.js`);
  result.browser_capabilities = await capabilityPage.evaluate(() => ({webrtc:typeof RTCPeerConnection === 'function'}));
  let physicalDeviceId=null;
  if(microphoneSource==='physical'){
    const devices=await capabilityPage.evaluate(async()=> (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput'&&d.deviceId&&!['default','communications'].includes(d.deviceId)).map(d=>({id:d.deviceId,label:d.label})));
    const matching=devices.filter(d=>new RegExp(physicalLabel,'i').test(d.label));
    assert.equal(matching.length,1,'Physical microphone selection must match exactly one native input');
    assert.ok(!/cable|virtual|stereo mix|monitor|fake/i.test(matching[0].label),'Selected input identifies a virtual or test source');
    physicalDeviceId=matching[0].id;result.physical_input_label=matching[0].label;
  }
  await capabilityPage.close();
  assert.ok(result.browser_capabilities.webrtc, 'This browser build does not expose RTCPeerConnection; real WebRTC acceptance cannot run');
  if (microphoneTest) result.microphone_source = {kind:microphoneSource, permission_prompt_tested:false, physical_device:microphoneSource==='physical'};
  if (microphoneTest && microphoneSource === 'generated') {
    // Replace only capture hardware at the browser boundary. The production
    // capture owner, authorization, RTP, gateway mixer and playback stay real.
    await context.addInitScript(({frequency}) => {
      let source;
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
        if (!constraints?.audio || constraints.video) throw new DOMException('Audio fixture only', 'NotSupportedError');
        if (!source) {
          const context = new AudioContext({sampleRate:48000});
          const oscillator = context.createOscillator(), gain = context.createGain();
          const destination = context.createMediaStreamDestination();
          oscillator.frequency.value = frequency; gain.gain.value = 0.2;
          oscillator.connect(gain); gain.connect(destination); oscillator.start();
          source = {context, destination};
        }
        await source.context.resume();
        return new MediaStream([source.destination.stream.getAudioTracks()[0].clone()]);
      }});
    }, {frequency:microphoneFrequency});
  }
  await context.addInitScript(({ microphoneTest, physicalDeviceId }) => {
    localStorage.setItem('mlSettings', JSON.stringify({ videoSize: '720p', fps: 30, bitrate: 8000, videoCodec: 'h264',
      dataTransport: 'webrtc', forceVideoElementRenderer: true, canvasRenderer: false, playAudioLocal: false,
      microphone: microphoneTest, microphoneInput:{deviceId:physicalDeviceId??'',echoCancellation:true,noiseSuppression:true,autoGainControl:true}, enterFullscreenOnStreamStart: false, language: 'en' }));
    window.__acceptancePeers = [];
    // Playback-quality counters reset when a renderer/track is replaced.
    // Count frames actually presented across renderer lifetimes instead.
    window.__presentedVideoFrames = 0;
    const watchedVideos = new WeakSet();
    const watchVideos = () => {
      for(const video of document.querySelectorAll('video')) {
        if(watchedVideos.has(video))continue;
        watchedVideos.add(video);
        const presented = () => {
          if(video.isConnected)window.__presentedVideoFrames++;
          video.requestVideoFrameCallback(presented);
        };
        video.requestVideoFrameCallback(presented);
      }
    };
    new MutationObserver(watchVideos).observe(document,{childList:true,subtree:true});
    watchVideos();
    const Original = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Original { constructor(...args) { super(...args); window.__acceptancePeers.push(this); } };
  }, { microphoneTest: microphoneTest || webMicrophoneToAndroid, physicalDeviceId });
  const pages = [];
  const pageErrors = [];
  const videoFrames = page => page.evaluate(() => window.__presentedVideoFrames);
  for (let i = 0; i < clientCount-(androidSerial?1:0); i++) {
    const page = await context.newPage(); pages.push(page);
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(`${gateway}/stream.html?hostId=${host.host_id}&appId=${desktop.app_id}#join=${invite.invitation}`);
    try {
      await page.waitForFunction(() => { const video = document.querySelector('video'); return video && video.videoWidth > 0 && window.__presentedVideoFrames > 15; }, null, { timeout: 60000 });
    } catch(error) {
      result.page_errors = [...pageErrors];
      result.startup_failure = {client:i+1,diagnostics:await page.evaluate(async()=>{
        const video=document.querySelector('video');
        const peers=await Promise.all(window.__acceptancePeers.map(async peer=>{
          const stats=[...(await peer.getStats()).values()];
          return {state:peer.connectionState,ice:peer.iceConnectionState,
            inbound:stats.filter(s=>s.type==='inbound-rtp').map(s=>({kind:s.kind,codecId:s.codecId,packetsReceived:s.packetsReceived,bytesReceived:s.bytesReceived,framesReceived:s.framesReceived,framesDecoded:s.framesDecoded,keyFramesDecoded:s.keyFramesDecoded,pliCount:s.pliCount,firCount:s.firCount})),
            codecs:stats.filter(s=>s.type==='codec').map(s=>({id:s.id,mimeType:s.mimeType,sdpFmtpLine:s.sdpFmtpLine}))};
        }));
        return {video:video?{readyState:video.readyState,width:video.videoWidth,frames:video.getVideoPlaybackQuality().totalVideoFrames,presented:window.__presentedVideoFrames,paused:video.paused,error:video.error?.code}:null,peers};
      }).catch(()=>({unavailable:true}))};
      throw error;
    }
    assert.equal(await page.locator('#ml-api-name').count(), 0);
    console.log(`Viewer ${i + 1}/${clientCount} is decoding`);
  }
  if (applicationExample && !verifyInput && !verifyNativeExit) {
    // Android audio uses one persistent observer coordinated with the actual
    // native playout recording below; retain the shared picture verification.
    if (!androidAudio) {
      if (observePulseTarget) {
        for (const page of pages) {
          await page.locator('#input').press('Space', { timeout: 5000 });
          await page.waitForFunction(() => {
            const player = document.querySelector('audio.audio-stream');
            const track = window.__acceptancePeers.at(-1)?.getReceivers().find(receiver => receiver.track.kind === 'audio')?.track;
            return track && player?.srcObject?.getAudioTracks().includes(track) &&
              player.currentTime > 0 && !player.muted && !player.paused;
          }, null, { timeout: 5000 });
        }
        result.program_audio_observation = 'playing_product_element_and_decoded_receiver_track';
      }
      result.program_audio_db = await Promise.all(pages.map(page => measureViewerTone(page)));
      result.program_audio_diagnostics = await Promise.all(pages.map(page => page.evaluate(async () => {
        const peer = window.__acceptancePeers.at(-1);
        const stats = peer ? [...(await peer.getStats()).values()] : [];
        const track = peer?.getReceivers().find(receiver => receiver.track.kind === 'audio')?.track;
        return {
          peer_state: peer?.connectionState,
          probe_state: window.__toneProbe?.context.state,
          track: track ? { enabled: track.enabled, muted: track.muted, state: track.readyState } : null,
          inbound: stats.filter(stat => stat.type === 'inbound-rtp' && stat.kind === 'audio').map(stat => ({
            packetsReceived: stat.packetsReceived, packetsLost: stat.packetsLost,
            bytesReceived: stat.bytesReceived, jitter: stat.jitter,
            totalAudioEnergy: stat.totalAudioEnergy, totalSamplesDuration: stat.totalSamplesDuration,
            concealedSamples: stat.concealedSamples, silentConcealedSamples: stat.silentConcealedSamples,
            totalSamplesReceived: stat.totalSamplesReceived,
          })),
        };
      })));
    }
    const picture = await pages[0].evaluate(() => {
      const video = document.querySelector('video'), canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    fs.writeFileSync(path.join(output, 'application-frame.png'), Buffer.from(picture, 'base64'));
    if (!androidAudio) {
      if (observePulseTarget && result.program_audio_db.some(level => level <= -65)) {
        // Preserve the original spectrum and verdict. Distinguish a late first
        // decoded sample from a receiver that stays silent on an established peer.
        result.program_audio_followup = await Promise.all(pages.map(async (page, index) => {
          if (result.program_audio_db[index] > -65) return null;
          const started = Date.now();
          try {
            await waitForPageCondition(page, async () => {
              const peer = window.__acceptancePeers.at(-1);
              if (peer?.connectionState !== 'connected') return false;
              return [...(await peer.getStats()).values()].some(stat =>
                stat.type === 'inbound-rtp' && stat.kind === 'audio' && stat.totalAudioEnergy > 0);
            }, null, {timeout: 15000});
            return {first_energy_wait_ms: Date.now() - started, tone_db: await measureViewerTone(page)};
          } catch (error) {
            return {elapsed_ms: Date.now() - started, error: error.message};
          }
        }));
      }
      assert.ok(result.program_audio_db.every(level => level > -65), 'Every viewer must receive the example process-tree 997 Hz tone');
      if(!microphoneTest)await Promise.all(pages.map(page=>page.evaluate(()=>window.__toneProbe.context.close())));
    }
  }
  let observed;
  for (let i = 0; i < 30; i++) {
    const status = await api('/media-control');
    observed = status.observations?.[invite.session_id];
    if (status.observations_valid && observed?.subscribers === clientCount && observed.upstream_active) break;
    await delay(200);
  }
  assert.equal(observed?.subscribers, clientCount);
  assert.equal(observed.upstream_active, true);
  result.shared_observation = observed;
  const current = await api(`/stream-sessions/${invite.session_id}`);
  if (verifyNativeExit) {
    await require('./lib/native-exit-acceptance.cjs').verifyNativeExit({pages, api, sunshine, control, gateway, sessionId:invite.session_id, app:ownedApp, example:applicationExample, report:result, save});
    assert.deepEqual(pageErrors, []);
    result.gateway_sha256=sha(gatewayBinary); result.orchestrator_sha256=sha(orchestratorBinary); result.passed=true;
    return; // Only the passive-exit case; common cleanup runs after its assertions.
  }
  if(androidSerial){
    if(androidAudio) {
      const options = {android,adb:androidAdb,serial:androidSerial,page:pages[0],api,sessionId:invite.session_id,app:ownedApp,example:applicationExample,audioProbe,captureDevice:targetCapture,grpcConfig:argument('--android-grpc-config'),report:result,save};
      if (webMicrophoneToAndroid) {
        const {verifyWebMicrophoneToAndroid} = require('./lib/web-microphone-android-acceptance.cjs');
        result.target_recording.measurements = await verifyWebMicrophoneToAndroid({...options, frequency: microphoneFrequency});
      } else {
        await require('./lib/android-audio-acceptance.cjs').verifyAndroidAudio(options);
        assert.equal(result.android_audio.passed,true);
        result.target_recording.measurements={baseline:result.android_audio.baseline,android_controller:result.android_audio.authorized,android_revoked:result.android_audio.revoked};
      }
      result.target_recording.passed=true;
      assert.deepEqual(pageErrors,[]);
      result.upstream_connections=(fs.readFileSync(path.join(output,'gateway.log'),'utf8').match(/: connected control stream\r?\n/g)||[]).length;
      assert.equal(result.upstream_connections,1,'Android and Web must share one actual upstream');
    } else await require('./lib/android-input-acceptance.cjs').verifyAndroidInput({android,page:pages[0],api,sessionId:invite.session_id,app:ownedApp,example:applicationExample,report:result,save});
    result.gateway_sha256=sha(gatewayBinary);result.orchestrator_sha256=sha(orchestratorBinary);result.passed=true;
    return; // This mode ends after its own cross-client assertions and common cleanup.
  }
  if (verifyInput) await require('./lib/browser-input-acceptance.cjs').verifyBrowserInput({pages, api, sessionId:invite.session_id, app:ownedApp, example:applicationExample, report:result, save});
  const ids = Object.keys(current.connections);
  assert.equal(ids.length, clientCount);
  const claimed = await api(`/stream-sessions/${invite.session_id}/controller/${ids[0]}`, 'POST');
  const transferred = await api(`/stream-sessions/${invite.session_id}/controller/${ids[1]}`, 'PUT', {
    expected_controller_connection_id: ids[0], expected_control_epoch: claimed.control_epoch,
  });
  assert.equal(transferred.controller_connection_id, ids[1]);
  assert.equal(Object.values(transferred.connections).filter(c => c.role === 'controller').length, 1);
  await api(`/stream-sessions/${invite.session_id}/controller`, 'DELETE');
  result.control_transfer = { unique_controller: true, epoch_before: claimed.control_epoch, epoch_after: transferred.control_epoch };
  let configurationPage;
  let applyEncoderDuringMicrophone;
  if(process.argv.includes('--edit-encoder-configuration')) {
    const nativeBefore=applyManagedEncoder?await sunshine('/api/config'):null;
    assert.ok(applicationExample,'Encoder editing requires the isolated source encoder');
    const before=await api('/encoder-configuration');
    assert.equal(before.apply_policy,'encoder_restart');
    assert.equal(before.runtime_verified,false);
    assert.match(before.loaded_revision,/^"[a-f0-9]{64}"$/i);
    assert.match(before.instance_id,/^[a-f0-9]{64}$/i);
    assert.ok(before.overridden_keys.includes('sunshine_name'));
    assert.ok(before.redacted_keys.includes('pkey'));
    assert.equal(before.values.pkey,null);
    const adminPage=await context.newPage();
    adminPage.on('pageerror',error=>pageErrors.push(error.message));
    await adminPage.goto(control+'/login');
    await adminPage.getByLabel('用户名',{exact:true}).fill(credentials.username);
    await adminPage.getByLabel('密码',{exact:true}).fill(credentials.password);
    await adminPage.getByRole('button',{name:'登录控制台',exact:true}).click();
    await adminPage.getByRole('heading',{name:'工作台',exact:true}).waitFor();
    await adminPage.locator('nav a[href="/settings"]').click();
    await adminPage.locator('#encoder-setting-sunshine_name').fill('Stream Kit encoder acceptance');
    if(editVulkan) {
      await adminPage.getByLabel('选择常用编码参数').selectOption('vk_rc_mode');
      await adminPage.locator('#encoder-setting-vk_rc_mode').selectOption('4');
    }
    await adminPage.getByRole('button',{name:'保存编码器配置',exact:true}).click();
    await adminPage.getByRole('status').filter({hasText:'配置已保存，需重启编码器后生效'}).waitFor();
    const saved=await api('/encoder-configuration');
    assert.notEqual(saved.revision,before.revision);
    assert.equal(saved.values.sunshine_name,'Stream Kit encoder acceptance');
    if(editVulkan) {
      assert.equal(String(saved.values.vk_rc_mode),'4');
      result.vulkan_configuration={value:'4',saved:true,apply_policy:saved.apply_policy,runtime_verified:saved.runtime_verified};
    }
    assert.equal(saved.values.pkey,null);
    assert.equal(saved.loaded_revision,before.loaded_revision);
    assert.equal(saved.instance_id,before.instance_id);
    assert.equal(saved.restart_required,true);
    const stale=await fetch(control+'/api/v1/encoder-configuration',{method:'PATCH',headers:{Authorization:'Bearer '+login.data.token,'Content-Type':'application/json'},body:JSON.stringify({revision:before.revision,changes:{sunshine_name:'stale'}})});
    assert.equal(stale.status,409);
    assert.equal((await api('/encoder-configuration')).revision,saved.revision);
    const frames=await Promise.all(pages.map(page=>page.evaluate(()=>document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames)));
    await Promise.all(pages.map((page,index)=>waitForPageCondition(page,previous=>document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames>previous,frames[index],{timeout:15000})));
    await adminPage.screenshot({path:path.join(output,'encoder-settings.png'),fullPage:true});
    if(applyManagedEncoder){
      const apply=async selectedController=>{
        const started=Date.now();
        const selected=selectedController||await api(`/stream-sessions/${invite.session_id}/controller/${ids[0]}`,'POST');
        const priorPeers=await Promise.all(pages.map(page=>page.evaluate(()=>window.__acceptancePeers.length)));
        await adminPage.getByRole('button',{name:'重新读取编码器配置',exact:true}).click();
        await adminPage.getByRole('button',{name:'重启编码器并加载配置',exact:true}).click();
        await adminPage.getByRole('status').filter({hasText:'编码器已重启，新实例已读取目标配置文件'}).waitFor({timeout:90000});
        const applied=await api('/encoder-configuration');
        assert.equal(applied.loaded_revision,saved.revision);assert.equal(applied.restart_required,false);assert.notEqual(applied.instance_id,before.instance_id);
        const nativeAfter=await sunshine('/api/config');
        for(const [key,value]of Object.entries(nativeBefore))if(key!=='sunshine_name')assert.deepEqual(nativeAfter[key],value,`Untouched field changed: ${key}`);
        result.encoder_apply={passed:false,loaded_revision_verified:true};save();
        await Promise.all(pages.map((page,index)=>waitForPageCondition(page,async previous=>{
          const peers=window.__acceptancePeers,peer=peers.at(-1),video=document.querySelector('video');
          if(peers.length<=previous||peer?.connectionState!=='connected'||!video||video.readyState<2)return false;
          const stats=[...(await peer.getStats()).values()];
          return (stats.find(s=>s.type==='inbound-rtp'&&s.kind==='video')?.framesDecoded||0)>=30;
        },priorPeers[index],{timeout:60000})));
        const audio=await Promise.all(pages.map(page=>measureReceivedTone(page)));
        assert.ok(audio.every(level=>level>-65),'Every viewer must receive program audio after encoder replacement');
        await Promise.all(pages.map(page=>page.evaluate(()=>window.__toneProbe.context.close())));
        const resumed=await api(`/stream-sessions/${invite.session_id}`);
        assert.equal(resumed.controller_connection_id,selected.controller_connection_id);
        assert.equal(resumed.control_epoch,selected.control_epoch);
        assert.deepEqual(Object.keys(resumed.connections).sort(),ids.slice().sort());
        result.encoder_apply={passed:true,loaded_revision_verified:true,clients_recovered:clientCount,recovery_ms:Date.now()-started,peer_replacements_verified:true,program_audio_db:audio,connection_identity_preserved:true,control_epoch_preserved:true};
      };
      if(microphoneTest)applyEncoderDuringMicrophone=async selected=>{await apply(selected);await adminPage.close()};
      else await apply();
    }
    if(!applyManagedEncoder||!microphoneTest)await adminPage.close();
    result.encoder_configuration={passed:true,browser_form:true,conflict_rejected:true,video_continued:true,apply_policy:saved.apply_policy,runtime_verified:false,loaded_revision_preserved:true,command_line_override_reported:true,restart_required:saved.restart_required};
  }
  if (process.argv.includes('--edit-gateway-configuration')) {
    const before = await api('/gateway-configuration');
    assert.equal(before.apply_policy,'gateway_restart');
    assert.equal(before.restart_required,false);
    assert.equal(before.values.web_server.media_ticket_secret,null);
    const adminPage=await context.newPage();
    adminPage.on('pageerror',error=>pageErrors.push(error.message));
    await adminPage.goto(control+'/login');
    await adminPage.getByLabel('用户名',{exact:true}).fill(credentials.username);
    await adminPage.getByLabel('密码',{exact:true}).fill(credentials.password);
    await adminPage.getByRole('button',{name:'登录控制台',exact:true}).click();
    await adminPage.getByRole('heading',{name:'工作台',exact:true}).waitFor();
    await adminPage.locator('nav a[href="/settings"]').click();
    await adminPage.locator('summary').filter({hasText:'渲染主机连接'}).click();
    await adminPage.getByLabel('配对设备名称',{exact:true}).fill('Stream Kit managed acceptance');
    await adminPage.getByRole('button',{name:'保存网关配置',exact:true}).click();
    await adminPage.getByText('网关配置已保存，重启网关后生效。当前串流继续使用原配置。',{exact:true}).waitFor();
    let saved = await api('/gateway-configuration');
    assert.equal(saved.restart_required,true);
    assert.equal(saved.values.moonlight.pair_device_name,'Stream Kit managed acceptance');
    await adminPage.locator('summary').filter({hasText:'网络与 WebRTC'}).click();
    await adminPage.getByLabel('媒体 UDP 端口范围',{exact:true}).selectOption('enabled');
    await adminPage.getByLabel('起始端口',{exact:true}).fill('60000');
    await adminPage.getByLabel('结束端口',{exact:true}).fill('60100');
    await adminPage.getByRole('button',{name:'保存网关配置',exact:true}).click();
    await adminPage.getByText('网关配置已保存，重启网关后生效。当前串流继续使用原配置。',{exact:true}).waitFor();
    saved = await api('/gateway-configuration');
    assert.deepEqual(saved.values.webrtc.port_range,{min:60000,max:60100});
    assert.notEqual(saved.revision,before.revision);
    assert.equal((await api('/gateway-configuration')).revision,saved.revision);
    const stale = await fetch(control+'/api/v1/gateway-configuration',{method:'PATCH',headers:{Authorization:'Bearer '+login.data.token,'Content-Type':'application/json'},
      body:JSON.stringify({revision:before.revision,changes:{'/moonlight/pair_device_name':'stale'}})});
    assert.equal(stale.status,409);
    await adminPage.screenshot({path:path.join(output,'gateway-settings.png'),fullPage:true});
    if(applyManagedGateway)configurationPage=adminPage;
    else await adminPage.close();
    result.gateway_configuration = {passed:true,apply_policy:saved.apply_policy,saved_revision:saved.revision,restart_required:true,conflict_rejected:true,browser_form:true,
      scope:'Production administrator form through signed native file operation during active media; no gateway restart.'};
  }
  if (restartServices||applyManagedGateway) {
    const selected = await api(`/stream-sessions/${invite.session_id}/controller/${ids[0]}`, 'POST');
    const peerCounts = await Promise.all(pages.map(page => page.evaluate(() => window.__acceptancePeers.length)));
    const started = Date.now();
    // Terminate only the isolated child owned by this acceptance run. Restart
    // from the same config/data on the same port, without reloading browsers.
    let gatewayStoppedAt;
    if(applyManagedGateway){
      fs.writeFileSync(path.join(output,'gateway.log'),(await api('/components/web_server/logs?lines=2000')).join('\n')+'\n');
      const before=await api('/gateway-configuration');
      const response=configurationPage.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/gateway-configuration/apply',{timeout:100000});
      await configurationPage.getByRole('button',{name:'重启并应用已保存配置',exact:true}).click();
      const appliedResponse=await response;
      assert.equal(appliedResponse.status(),200);
      const applied=(await appliedResponse.json()).data;
      assert.equal(applied.running_revision,before.revision);
      assert.equal(applied.restart_required,false);
      assert.notEqual(applied.runtime.instance_id,before.runtime.instance_id);
      assert.equal(applied.runtime.process_id,(await api('/components/web_server')).pid);
      await configurationPage.getByText('网关已完成配置应用核验，当前进程已加载目标配置文件版本。',{exact:true}).waitFor();
      await configurationPage.screenshot({path:path.join(output,'gateway-applied.png'),fullPage:true});
      await configurationPage.close();
      result.managed_gateway_apply={passed:true,browser_form:true,runtime:applied.runtime,running_revision:applied.running_revision};
      gatewayStoppedAt=Date.now();
    }else{
      await stopProcess(gatewayProcess);
      gatewayStoppedAt=Date.now();
      gatewayProcess=launch(gatewayBinary,['--config-path',gatewayConfigFile,'run'],'gateway-restarted');
    }
    await ready(gateway + '/config.js');
    cookie = await gatewayLogin();
    await Promise.all(pages.map((page,index) => waitForPageCondition(page,async count => {
      const peers = window.__acceptancePeers;
      if(peers.length <= count) return false;
      const peer = peers.at(-1);
      if(peer.connectionState !== 'connected') return false;
      const video=document.querySelector('video');
      const track=peer.getReceivers().find(receiver=>receiver.track.kind==='video')?.track;
      if(!video?.srcObject?.getVideoTracks().includes(track) || video.getVideoPlaybackQuality().totalVideoFrames<=15) return false;
      const frames=[...(await peer.getStats()).values()].find(s => s.type === 'inbound-rtp' && s.kind === 'video')?.framesDecoded || 0;
      if(window.__restartProbe?.peer!==peer)window.__restartProbe={peer,frames};
      return frames > window.__restartProbe.frames+15;
    }, peerCounts[index], { timeout: 90000 })));
    let restartedStatus;
    for(let i=0;i<100;i++) {
      restartedStatus = await api('/media-control');
      if(restartedStatus.observations_valid && restartedStatus.acknowledged_at_ms >= gatewayStoppedAt && restartedStatus.observations[invite.session_id]?.subscribers === clientCount) break;
      await delay(200);
    }
    result.gateway_restart_observation = restartedStatus;
    assert.ok(restartedStatus.observations_valid && restartedStatus.acknowledged_at_ms >= gatewayStoppedAt && restartedStatus.observations[invite.session_id]?.subscribers === clientCount, 'Restarted gateway must freshly confirm the recovered subscribers');
    const recovered = await api(`/stream-sessions/${invite.session_id}`);
    assert.deepEqual(Object.keys(recovered.connections).sort(), [...ids].sort(), 'Gateway recovery must retain logical connections');
    assert.equal(recovered.controller_connection_id, selected.controller_connection_id);
    assert.equal(recovered.control_epoch, selected.control_epoch);
    result.gateway_restart = { recovered_ms: Date.now()-started, retained_connections:true, retained_control_epoch:true };
    if (result.gateway_configuration) {
      const applied = await api('/gateway-configuration');
      assert.equal(applied.running_revision,result.gateway_configuration.saved_revision);
      assert.equal(applied.restart_required,false);
      const candidates = await Promise.all(pages.map(page=>page.evaluate(async()=>{
        const stats=await window.__acceptancePeers.at(-1).getStats();
        const transport=[...stats.values()].find(item=>item.type==='transport'&&item.selectedCandidatePairId);
        const pair=transport?stats.get(transport.selectedCandidatePairId):[...stats.values()].find(item=>item.type==='candidate-pair'&&item.state==='succeeded'&&item.nominated);
        return pair ? stats.get(pair.remoteCandidateId) : null;
      })));
      result.gateway_restart.remote_candidates=candidates;
      const ports=candidates.map(candidate=>candidate?.port);
      for(const port of ports) assert.ok(Number.isInteger(port)&&port>=60000&&port<=60100,'Recovered media must use the configured UDP range');
      result.gateway_restart.applied_revision=applied.running_revision;
      result.gateway_restart.remote_udp_ports=ports;
    }
    console.log('Gateway restart recovered without page reload');
    if(applyManagedGateway&&applicationExample){
      const audioState=page=>page.evaluate(async()=>{
        const peer=window.__acceptancePeers.at(-1),track=peer.getReceivers().find(r=>r.track.kind==='audio')?.track;
        const stats=[...(await peer.getStats()).values()];
        return {peer_count:window.__acceptancePeers.length,state:peer.connectionState,track:track?{state:track.readyState,muted:track.muted,enabled:track.enabled}:null,
          inbound:stats.filter(s=>s.type==='inbound-rtp'&&s.kind==='audio').map(s=>({packets:s.packetsReceived,bytes:s.bytesReceived,energy:s.totalAudioEnergy,level:s.audioLevel,samples:s.totalSamplesReceived,concealed:s.concealedSamples}))};
      });
      result.managed_gateway_apply.audio_before=await Promise.all(pages.map(audioState));
      try {
        await Promise.all(pages.map(page=>waitForPageCondition(page,async()=>{
          const peer=window.__acceptancePeers.at(-1),track=peer.getReceivers().find(r=>r.track.kind==='audio')?.track;
          if(peer.connectionState!=='connected'||!track||track.readyState!=='live'||track.muted)return false;
          return [...(await peer.getStats()).values()].some(s=>s.type==='inbound-rtp'&&s.kind==='audio'&&s.packetsReceived>=50);
        },null,{timeout:15000})));
      } finally {
        result.managed_gateway_apply.audio_ready=await Promise.all(pages.map(audioState));save();
      }
      result.managed_gateway_apply.program_audio_db=await Promise.all(pages.map(page=>measureReceivedTone(page,997)));
      assert.ok(result.managed_gateway_apply.program_audio_db.every(level=>level>-65),'Program audio must resume on every current peer after managed apply');
      await Promise.all(pages.map(page=>page.evaluate(()=>window.__toneProbe.context.close())));
    }
    if(restartServices){
    const beforeControl = await Promise.all(pages.map(videoFrames));
    await stopProcess(controlProcess);
    launch(orchestratorBinary, ['--config', controlConfigFile], 'orchestrator-restarted');
    await ready(control + '/api/v1/health');
    await delay(6000); // Observe the next existing browser heartbeat and state publication.
    const restored = await api(`/stream-sessions/${invite.session_id}`);
    assert.deepEqual(Object.keys(restored.connections).sort(), [...ids].sort(), 'Control restart must restore persisted connections');
    assert.equal(restored.controller_connection_id, selected.controller_connection_id);
    assert.equal(restored.control_epoch, selected.control_epoch);
    const status = await api('/media-control');
    result.control_restart_observation = status;
    result.control_restart_frames = await Promise.all(pages.map(async(page,index)=>({
      client:index+1,before:beforeControl[index],after:await videoFrames(page),
      transport:await page.evaluate(async()=>{
        const peer=window.__acceptancePeers.at(-1);
        const stats=[...(await peer.getStats()).values()];
        return {state:peer.connectionState,ice:peer.iceConnectionState,
          inbound:stats.filter(s=>s.type==='inbound-rtp').map(s=>({kind:s.kind,packetsReceived:s.packetsReceived,bytesReceived:s.bytesReceived,framesReceived:s.framesReceived,framesDecoded:s.framesDecoded,keyFramesDecoded:s.keyFramesDecoded,pliCount:s.pliCount,firCount:s.firCount}))};
      }).catch(()=>({unavailable:true}))
    })));
    save();
    assert.ok(status.observations_valid && status.observations[invite.session_id]?.subscribers === clientCount);
    for(const frames of result.control_restart_frames) assert.ok(frames.after > frames.before+15, `Video must continue across control restart (client ${frames.client}: ${frames.before} -> ${frames.after})`);
    result.control_restart = { restored_connections:true, retained_control_epoch:true, video_continued:true };
    await api(`/stream-sessions/${invite.session_id}/controller`, 'DELETE');
    console.log('Control restart retained session and unique controller');
    }else await api(`/stream-sessions/${invite.session_id}/controller`, 'DELETE');
  }
  if(microphoneTest&&microphoneSource==='physical'){
    await exercisePhysicalMicrophone({pages,api,sessionId:invite.session_id,probe:audioProbe,targetCapture,deviceId:physicalDeviceId,result,save,programLevels:()=>Promise.all(pages.map(page=>measureReceivedTone(page,997)))});
    result.target_recording.passed=true;
  }else if (microphoneTest) {
    const measure = page => measureViewerTone(page, microphoneFrequency);
    const recordTarget = async (phase, withPulseObservation = false) => {
      if(!audioProbe)return null;
      if(ue5Build){
        // Use the application under acceptance as the recorder. A second native
        // probe recording the same endpoint adds no evidence about UE reception.
        const ue5=await startUE5Capture({editor:ue5Editor,project:ue5Project,deviceId:result.ue5_recording.selected_device.id,durationMs:3000,resultFile:path.join(output,`ue5-${phase}.json`),logFile:path.join(output,`ue5-${phase}.log`)});
        const captured=await ue5.done;
        const measurement={recorder:'UE5 AudioCaptureCore',capture:{captured_frames:captured.captured_frames,dropped_frames:captured.dropped_frames,sample_rate:captured.sample_rate,error:captured.error??null},microphone:captured.client_tone,program:captured.program_tone};
        result.target_recording.measurements[phase]=measurement;
        (result.ue5_recording.measurements??={})[phase]=captured;save();
        assert.ok(captured.captured_frames>=48000,'UE5 did not capture one second of actual PCM');
        return measurement;
      }
      const started=await audioProbe.command('capture',{device_id:targetCapture});
      assert.ok(!started.error,`Target recording could not start: ${started.error}`);
      const pulseObservation = withPulseObservation
        ? Promise.all([observePulseSource(targetRender.split(':')[1] + '.monitor'), observePulseSource(targetCapture.split(':')[1])])
        : null;
      await delay(2200);
      const stopped=await audioProbe.command('stop');
      result.target_recording.measurements[phase]={capture:stopped.data,error:stopped.error};save();
      assert.ok(!stopped.error && !stopped.data.error && stopped.data.captured_frames>=48000,'Target recording failed or did not capture one second of PCM');
      assert.ok(stopped.data.dropped_frames<stopped.data.captured_frames/100,'Target recording dropped more than 1% of frames');
      const microphone=await audioProbe.command('analyze',{frequency_hz:microphoneFrequency});
      const program=applicationExample?await audioProbe.command('analyze',{frequency_hz:997}):null;
      assert.ok(!microphone.error && !program?.error,'Target PCM analysis failed');
      const measurement={capture:stopped.data,microphone:microphone.data,program:program?.data};
      if (pulseObservation) measurement.independent_pulse_observations = await pulseObservation;
      result.target_recording.measurements[phase]=measurement;save();
      return measurement;
    };
    const startMicrophone = async page => {
      await page.waitForFunction(() => !!window.app.getStream().getMicrophoneListener());
      await page.waitForFunction(() => window.app.getStream().mediaAccess.role === 'controller');
      await page.evaluate(() => window.app.getStream().getMicrophoneListener().onUserInteraction());
      await page.waitForFunction(() => window.app.getStream().getMicrophoneListener().isLive());
    };
    const connectionId = page => page.evaluate(() => window.app.getStream().mediaAccess.connectionId);
    const [speaker, listener] = await Promise.all(pages.map(connectionId));
    const levels = { frequency_hz: microphoneFrequency };
    result.microphone_tone = levels;
    const requireTargetTone = async (measurement, message) => {
      if (!measurement || measurement.microphone.mean_amplitude > 0.01) return;
      const state = await api('/media-control').catch(() => null);
      const observed = state?.observations?.[invite.session_id];
      const target = observed?.microphone_target;
      result.failed_target_observation = {
        observations_valid: state?.observations_valid === true,
        subscribers: observed?.subscribers ?? null,
        target_state: target?.state ?? null,
        target_epoch: target?.epoch ?? null,
        device_open: target?.device?.device_open ?? null,
        device_sample_frames: target?.device?.device_sample_frames ?? null,
        dropped_frames: target?.device?.dropped_frames ?? null,
        xruns: target?.device?.xruns ?? null,
      };
      save();
      // Validate normal playback before introducing extra PulseAudio readers.
      // If the first recording failed, keep its verdict and sample both ends
      // under the same control grant to localize the loss or a timing change.
      if (observePulseTarget) {
        try {
          const diagnostic = await recordTarget('native_target_diagnostic', true);
          result.failed_target_observation.native_capture_changed_with_observers =
            diagnostic.microphone.mean_amplitude > 0.01;
        } catch (error) {
          result.failed_target_observation.diagnostic_error = error.message;
        }
        save();
      }
      assert.fail(message);
    };
    await pages[0].waitForFunction(() => !!window.app.getStream().getMicrophoneListener());
    await pages[0].evaluate(() => window.app.getStream().getMicrophoneListener().onUserInteraction());
    assert.equal(await pages[0].evaluate(() => window.app.getStream().getMicrophoneListener().isLive()), false,
      'A viewer gesture must not start the product microphone');
    // Deliberately adversarial peer: bypass only the client-side UI guard to
    // prove the server rejects an unauthorized, genuine browser audio track.
    await pages[0].evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const track = stream.getAudioTracks()[0];
      const sender = window.__acceptancePeers.flatMap(pc => pc.getTransceivers()).find(t => t.direction === 'sendonly').sender;
      window.__hostileMicrophone = { stream, sender };
      await sender.replaceTrack(track);
    });
    await delay(2000);
    levels.viewer_denied_db = await measure(pages[1]);
    const deniedTarget=await recordTarget('viewer_denied');
    if(deniedTarget)assert.ok(deniedTarget.microphone.peak_amplitude<0.003,'Unauthorized microphone reached target input');
    await pages[0].evaluate(async () => {
      window.__hostileMicrophone.stream.getTracks().forEach(track => track.stop());
      await window.__hostileMicrophone.sender.replaceTrack(null);
    });
    const active = await api(`/stream-sessions/${invite.session_id}/controller/${speaker}`, 'POST');
    await startMicrophone(pages[0]);
    await delay(2000);
    levels.controller_broadcast_db = await measure(pages[1]);
    const receivedTarget=await recordTarget('controller');
    await requireTargetTone(receivedTarget, 'Client microphone missing from target recording');
    if(receivedTarget) {
      if(receivedTarget.program)assert.ok(receivedTarget.program.peak_amplitude<0.003,'Program output leaked into microphone target');
      if(ue5Build)result.ue5_recording.authorized_received=true;
    }
    assert.ok(levels.controller_broadcast_db > -55 && levels.controller_broadcast_db > levels.viewer_denied_db + 20,
      `Authorized microphone tone missing: ${JSON.stringify(levels)}`);
    if (applicationExample) {
      levels.simultaneous_program_db = await Promise.all(pages.map(page => measureViewerTone(page, 997)));
      assert.ok(levels.simultaneous_program_db.every(level => level > -65), 'Program audio must reach both viewers while microphone broadcasting');
    }
    if(applyEncoderDuringMicrophone){
      await applyEncoderDuringMicrophone(active);
      await waitForPageCondition(pages[0],()=>!!window.app.getStream().getMicrophoneListener()?.isLive(),null,{timeout:15000});
      const afterRestart=await measure(pages[1]);
      assert.ok(afterRestart>-55&&afterRestart>levels.viewer_denied_db+20,'Authorized microphone must resume broadcasting after encoder restart without another gesture');
      assert.equal(await pages[1].evaluate(()=>window.app.getStream().getMicrophoneListener()?.isLive()||false),false,'Viewer microphone must remain stopped across encoder replacement');
      result.encoder_microphone_recovery={passed:true,broadcast_db:afterRestart,viewer_capture_denied:true,additional_gesture_required:false};save();
    }
    if (targetSwitch) {
      const before = await Promise.all(pages.map(videoFrames));
      const observations = [];
      for (const mode of ['disabled','upstream']) {
        const latest=await api(`/stream-sessions/${invite.session_id}`);
        const saved=await api(`/stream-sessions/${invite.session_id}/audio-target`,'PATCH',{
          expected_epoch:latest.audio.target.epoch,target:{mode,render_device_id:'',capture_device_id:''},
        });
        let applied;
        for(let i=0;i<40;i++) {
          const state=await api('/media-control');
          const observed=state.observations?.[invite.session_id];
          if(state.observations_valid && observed?.microphone_target.epoch===saved.audio.target.epoch &&
            (mode==='disabled' ? observed.microphone_target.state==='disabled' : ['unconfigured','upstream_transport'].includes(observed.microphone_target.state))) { applied=observed;break; }
          await delay(100);
        }
        assert.ok(applied,`Target mode ${mode} did not settle`);
        assert.equal(applied.subscribers,clientCount);
        const level=await measure(pages[1]);
        assert.ok(level>-55,`Target mode ${mode} interrupted microphone broadcast`);
        observations.push({mode,epoch:saved.audio.target.epoch,state:applied.microphone_target.state,broadcast_db:level});
      }
      for(let i=0;i<pages.length;i++) assert.ok(await videoFrames(pages[i])>before[i]+15,'Target change interrupted video');
      result.target_mode_switch={observations,video_continued:true,scope:'Live disabled/upstream target selection; local virtual endpoint recording is not exercised.'};
      console.log('Live audio target mode switching preserved video and controller microphone broadcast');
    }
    await api(`/stream-sessions/${invite.session_id}/controller/${listener}`, 'PUT', {
      expected_controller_connection_id: speaker, expected_control_epoch: active.control_epoch,
    });
    await delay(2000);
    levels.previous_controller_denied_db = await measure(pages[1]);
    const transferredTarget=await recordTarget('previous_controller_denied');
    if(transferredTarget)assert.ok(transferredTarget.microphone.peak_amplitude<0.003,'Previous controller microphone survived transfer to target');
    assert.ok(levels.previous_controller_denied_db < levels.controller_broadcast_db - 20,
      `Previous controller microphone survived transfer: ${JSON.stringify(levels)}`);
    await pages[0].waitForFunction(() => !window.app.getStream().getMicrophoneListener().isLive(), null, { timeout: 10000 });
    await startMicrophone(pages[1]);
    await delay(2000);
    levels.new_controller_broadcast_db = await measure(pages[0]);
    const newControllerTarget=await recordTarget('new_controller');
    await requireTargetTone(newControllerTarget, 'New controller microphone missing from target recording');
    assert.ok(levels.new_controller_broadcast_db > -55, 'New controller microphone must broadcast');
    await api(`/stream-sessions/${invite.session_id}/controller`, 'DELETE');
    await delay(2000);
    levels.released_db = await measure(pages[0]);
    const releasedTarget=await recordTarget('released');
    if(releasedTarget) {
      assert.ok(releasedTarget.microphone.peak_amplitude<0.003,'Revoked microphone remained in target recording');
      result.target_recording.passed=true;
      if(ue5Build)result.ue5_recording.passed=true;
      result.scope+=ue5Build?' UE5 recorded every authorization phase with an explicit endpoint.':' Target input PCM verified with explicit endpoints and controller revocation; no UE5 or physical microphone claim.';
    }
    assert.ok(levels.released_db < levels.new_controller_broadcast_db - 20, 'Released microphone must be inaudible');
    await pages[1].waitForFunction(() => !window.app.getStream().getMicrophoneListener().isLive(), null, { timeout: 10000 });
    result.microphone_capture_released_on_revocation = true;
    for (const page of pages) await page.evaluate(() => {
      const audioContext = window.__toneProbe?.context;
      if (audioContext && audioContext.state !== 'closed') return audioContext.close();
    });
  }
  if (expireClientLease) {
    const page = pages[0];
    const connectionId = await page.evaluate(() => window.app.getStream().mediaAccess.connectionId);
    await api(`/stream-sessions/${invite.session_id}/controller/${connectionId}`, 'POST');
    let peerCount;
    const route = `${control}/**`;
    const abort = request => request.abort('internetdisconnected');
    await page.route(route, abort);
    const started = Date.now();
    let expired;
    try {
      for (let attempt = 0; attempt < 35; attempt++) {
        expired = await api(`/stream-sessions/${invite.session_id}`);
        if (!expired.connections[connectionId]) break;
        await delay(1000);
      }
      assert.ok(!expired.connections[connectionId], 'HTTP outage must expire the client lease');
      assert.ok(!expired.controller_connection_id, 'Expiry must revoke controller authority');
      assert.equal(Object.keys(expired.connections).length, clientCount - 1);
      let applied;
      for (let attempt = 0; attempt < 30; attempt++) {
        const status = await api('/media-control');
        applied = status.observations_valid && status.observations?.[invite.session_id];
        if (applied && applied.subscribers === clientCount - 1) break;
        await delay(200);
      }
      assert.equal(applied?.subscribers, clientCount - 1, 'Gateway must apply expired membership before restoring HTTP');
      peerCount = await page.evaluate(() => window.__acceptancePeers.length);
    } finally { await page.unroute(route, abort); }
    let recovered;
    for (let attempt = 0; attempt < 45; attempt++) {
      recovered = await api(`/stream-sessions/${invite.session_id}`);
      if (recovered.connections[connectionId]) break;
      await delay(1000);
    }
    assert.equal(Object.keys(recovered.connections).length, clientCount, 'Heartbeat must restore authoritative membership');
    let restoredMedia;
    for (let attempt = 0; attempt < 90; attempt++) {
      const browserMedia = await page.evaluate(async () => {
        const peers = window.__acceptancePeers, peer = peers.at(-1);
        const stats = [...(await peer.getStats()).values()];
        return { peers:peers.length, state:peer.connectionState,
          frames:stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video')?.framesDecoded || 0 };
      });
      const status = await api('/media-control');
      restoredMedia = { ...browserMedia, prior_peers:peerCount, subscribers:status.observations?.[invite.session_id]?.subscribers,
        observations_valid:status.observations_valid };
      if (restoredMedia.peers > peerCount && restoredMedia.state === 'connected' && restoredMedia.frames > 15 &&
          restoredMedia.observations_valid && restoredMedia.subscribers === clientCount) break;
      await delay(1000);
    }
    assert.ok(restoredMedia.peers > peerCount && restoredMedia.state === 'connected' && restoredMedia.frames > 15 &&
      restoredMedia.observations_valid && restoredMedia.subscribers === clientCount, `Media did not recover: ${JSON.stringify(restoredMedia)}`);
    assert.equal(recovered.connections[connectionId].role, 'viewer');
    assert.ok(!recovered.controller_connection_id);
    assert.ok(!recovered.connections[connectionId].microphone_live);
    assert.equal(await page.evaluate(() => window.app.getStream().mediaAccess.connectionId), connectionId);
    result.expired_lease_recovery = { passed:true, connection_id:connectionId, elapsed_ms:Date.now()-started, media:restoredMedia,
      scope:'One browser HTTP control-plane outage until lease expiry, followed by new decoded media without reload; not a UDP or system network outage.' };
    save();
    console.log('Expired client lease recovered as viewer without restoring controller authority');
  }
  const firstFrames = await Promise.all(pages.map(videoFrames));
  const mediaSnapshot = () => Promise.all(pages.map(page => page.evaluate(async () => {
    const peer = window.__acceptancePeers.at(-1);
    const stats = [...(await peer.getStats()).values()];
    const video = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video');
    const audio = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'audio');
    return { state:peer.connectionState, frames:video?.framesDecoded || 0, audio_packets:audio?.packetsReceived || 0,
      video_packets_lost:video?.packetsLost || 0, audio_packets_lost:audio?.packetsLost || 0,
      video_jitter:video?.jitter || 0, audio_jitter:audio?.jitter || 0,
      audio_energy:audio?.totalAudioEnergy ?? null,
      audio_samples:audio?.totalSamplesReceived ?? null,
      audio_concealed_samples:audio?.concealedSamples ?? null,
      audio_silent_concealed_samples:audio?.silentConcealedSamples ?? null };
  })));
  let previousMedia = await mediaSnapshot();
  const holdStart = performance.now();
  const samplePath = path.join(output, 'continuous-media.jsonl');
  result.continuous_media = {samples:0,elapsed_ms:0,interval_ms:10000,clients:clientCount,passed:false,
    tone_samples:0,tone_interval_ms:applicationExample?60000:null,
    scope:'Periodic current-peer video decode and audio packet progress with signed shared-session observation, plus program-tone audibility for application examples; not continuous audio quality measurement.'};
  fs.writeFileSync(samplePath, JSON.stringify({elapsed_ms:0,clients:previousMedia})+'\n');
  let previousSampleAt = holdStart;
  let previousToneAt = -Infinity;
  while(performance.now()-holdStart < holdSeconds*1000) {
    // Keep the last observation window long enough to contain real RTP/frame
    // progress; scheduling overhead may extend the requested minimum by < 1s.
    await delay(Math.max(1000,Math.min(10000, holdSeconds*1000-(performance.now()-holdStart))));
    const samples = await mediaSnapshot();
    const status = await api('/media-control');
    const shared = status.observations?.[invite.session_id];
    const sampledAt = performance.now();
    const record = {elapsed_ms:Math.round(sampledAt-holdStart),interval_ms:Math.round(sampledAt-previousSampleAt),
      clients:samples,subscribers:shared?.subscribers,upstream_active:shared?.upstream_active,observations_valid:status.observations_valid};
    if(applicationExample&&(sampledAt-previousToneAt>=60000||sampledAt-holdStart>=holdSeconds*1000)) {
      record.program_audio_db=await Promise.all(pages.map(page=>measureReceivedTone(page,997)));
      previousToneAt=performance.now();
      result.continuous_media.tone_samples++;
    }
    fs.appendFileSync(samplePath,JSON.stringify(record)+'\n');
    result.continuous_media.samples++;
    result.continuous_media.elapsed_ms=record.elapsed_ms;
    save();
    assert.ok(status.observations_valid && shared?.subscribers===clientCount && shared.upstream_active,'Shared session changed during sustained playback');
    for(let i=0;i<samples.length;i++) {
      assert.equal(samples[i].state,'connected',`Viewer ${i+1} disconnected during sustained playback`);
      assert.ok(samples[i].frames>previousMedia[i].frames,`Viewer ${i+1} stopped decoding during sustained playback`);
      assert.ok(samples[i].audio_packets>previousMedia[i].audio_packets,`Viewer ${i+1} audio transport stalled during sustained playback`);
    }
    if(record.program_audio_db)assert.ok(record.program_audio_db.every(level=>Number.isFinite(level)&&level>-65),'Program tone missing during sustained playback despite audio packet progress');
    previousMedia=samples;previousSampleAt=sampledAt;
    if(result.continuous_media.samples%3===0)console.log(`Sustained playback: ${clientCount} viewers, ${Math.round(record.elapsed_ms/1000)} seconds`);
  }
  result.continuous_media.passed=holdSeconds>0;
  result.frames_before_disconnect = await Promise.all(pages.map(videoFrames));
  if(holdSeconds>0)for (let i = 0; i < clientCount; i++) assert.ok(result.frames_before_disconnect[i] > firstFrames[i], `Viewer ${i + 1} stalled`);
  result.inbound_media = await Promise.all(pages.map(page => page.evaluate(async () => {
    const streams = [];
    for (const pc of window.__acceptancePeers) {
      for (const stat of (await pc.getStats()).values()) {
        if (stat.type === 'inbound-rtp') streams.push({ kind: stat.kind, bytes: stat.bytesReceived,
          packets: stat.packetsReceived, lost: stat.packetsLost, jitter: stat.jitter, frames: stat.framesDecoded });
      }
    }
    return streams;
  })));
  for (const streams of result.inbound_media) {
    assert.ok(streams.some(s => s.kind === 'video' && s.frames > 15));
    assert.ok(streams.some(s => s.kind === 'audio' && s.packets > 0), 'Each viewer receives the shared audio track');
  }
  const departingSnapshot=await mediaSnapshot();
  await pages[0].evaluate(() => window.app.getStream().stop());
  await pages[0].close();
  await delay(2500);
  result.remaining_viewer_frames = await videoFrames(pages[1]);
  result.viewer_departure={before:departingSnapshot[1],after:await pages[1].evaluate(async()=>{
    const peer=window.__acceptancePeers.at(-1),stats=[...(await peer.getStats()).values()];
    const video=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='video'),audio=stats.find(s=>s.type==='inbound-rtp'&&s.kind==='audio');
    return {state:peer.connectionState,frames:video?.framesDecoded||0,audio_packets:audio?.packetsReceived||0,presented_frames:window.__presentedVideoFrames};
  }),shared:(await api('/media-control')).observations?.[invite.session_id]};save();
  assert.equal(result.viewer_departure.after.state,'connected');
  assert.ok(result.viewer_departure.after.frames>result.viewer_departure.before.frames+10,'Remaining viewer decoder must continue after another viewer leaves');
  assert.ok(result.viewer_departure.after.audio_packets>result.viewer_departure.before.audio_packets,'Remaining viewer audio must continue after another viewer leaves');
  assert.equal(result.viewer_departure.shared?.subscribers,clientCount-1);
  assert.equal(result.viewer_departure.shared?.upstream_active,true);
  assert.ok(result.remaining_viewer_frames > result.frames_before_disconnect[1] + 10, 'Remaining viewer must continue decoding after first viewer leaves');
  if (stopActive) {
    // The initial invitation can naturally expire during a long hold. Obtain
    // a fresh credential for this same generation so rejection proves revoke.
    const stopInvitation = await api('/stream-invitations','POST',{host_id:host.host_id,app_id:desktop.app_id});
    assert.equal(stopInvitation.session_id,invite.session_id,'Stop verification must use the active generation');
    if (deleteActive) {
      await api(`/apps/${ownedApp.id}?confirm=true`, 'DELETE');
      assert.equal(sha(applicationExample), result.application.example_sha256, 'Deleting a local registration must preserve the external program');
      for (const endpoint of ['/stream-invitations', '/stream-sessions']) {
        const stale = await fetch(control + '/api/v1' + endpoint, {
          method:'POST', headers:{ Authorization:'Bearer '+login.data.token, 'Content-Type':'application/json' },
          body:JSON.stringify({ host_id:host.host_id, app_id:desktop.app_id })
        });
        assert.equal(stale.status, 404, `Deleted application must be rejected by ${endpoint}`);
        assert.equal((await stale.json()).code, 'SESSION_NOT_FOUND');
      }
      result.deleted_application_readmission_rejected = true;
      result.deleted_active_registration = true;
    }
    await cleanupRenderer(); cleanupRenderer = null;
    const stopped = await api(`/stream-sessions/${invite.session_id}`);
    assert.equal(stopped.state, 'stopped');
    assert.deepEqual(stopped.connections, {});
    const oldJoin = await fetch(control + '/api/v1/client-sessions/join', { method:'POST', headers:{ Authorization:'Bearer '+stopInvitation.invitation } });
    assert.equal(oldJoin.status, 400, 'A stopped viewing invitation cannot readmit clients');
    assert.equal((await oldJoin.json()).code, 'SESSION_COMMAND_INVALID');
    for (const page of pages.slice(1)) await page.waitForFunction(() => window.__acceptancePeers.every(pc => pc.connectionState === 'closed'), null, {timeout:15000});
    for (let i=0;i<24;i++) {
      assert.equal((await sunshine('/api/stream-kit/runtime')).gamestream_id, 0, 'Browser reconnect restarted an administratively stopped program');
      await delay(500);
    }
    result.active_stop = { session_terminal:true, old_invitation_rejected:true, browser_transport_closed:true, idle_observation_seconds:12 };
  } else for (const page of pages.slice(1)) await page.evaluate(() => window.app.getStream().stop());
  for (let i = 0; i < 50; i++) {
    const status = await api('/media-control');
    observed = status.observations?.[invite.session_id];
    if (stopActive && status.observations_valid && !observed) break;
    if (status.observations_valid && observed?.subscribers === 0 && !observed.upstream_active) break;
    await delay(200);
  }
  if (stopActive) assert.equal(observed, undefined, 'Stopped generation must be absent from signed gateway authority');
  else {
    assert.equal(observed?.subscribers, 0);
    assert.equal(observed.upstream_active, false);
  }
  // The last media subscription ends its transport; Sunshine deliberately
  // retains the selected app for resume. Explicitly end only this run's app.
  if (cleanupRenderer) await cleanupRenderer();
  cleanupRenderer = null;
  assert.deepEqual(pageErrors, []);
  const upstreamCount = name => (fs.readFileSync(path.join(output, name), 'utf8').match(/: connected control stream\r?\n/g) || []).length;
  // SCM owns the gateway's stdout through its bounded component log buffer;
  // unlike a directly spawned child, it does not create our gateway.log file.
  if(serviceControl)fs.writeFileSync(path.join(output,'gateway.log'),(await api('/components/web_server/logs?lines=2000')).join('\n')+'\n');
  if(applyManagedGateway)fs.writeFileSync(path.join(output,'gateway-restarted.log'),(await api('/components/web_server/logs?lines=2000')).join('\n')+'\n');
  result.upstream_connections = upstreamCount('gateway.log');
  assert.equal(result.upstream_connections, applyManagedEncoder?2:1, 'Each encoder generation must share exactly one Moonlight transport connection');
  if (restartServices||applyManagedGateway) {
    result.restarted_upstream_connections = upstreamCount('gateway-restarted.log');
    assert.equal(result.restarted_upstream_connections, 1, 'Restarted gateway must still share one upstream');
  }
  result.final_observation = observed;
  result.passed = true;
  result.gateway_sha256 = sha(gatewayBinary);
  result.orchestrator_sha256 = sha(orchestratorBinary);
  result.browser = browser.version();
}
main().catch(error => { result.error = error.message; process.exitCode = 1; }).finally(async () => {
  if(android){try{android.close();}catch(error){result.android_cleanup_error=error.message;result.passed=false;process.exitCode=1;}}
  if(audioProbe) {
    try {await audioProbe.close()}
    catch(error){result.target_probe_cleanup_error=error.message;result.passed=false;process.exitCode=1}
  }
  if (browser) {
    try { await browser.close(); }
    catch (error) { result.browser_cleanup_error = error.message; result.passed = false; process.exitCode = 1; }
  }
  if (cleanupRenderer) {
    try { await cleanupRenderer(); }
    catch (error) { result.cleanup_error = error.message; result.passed = false; process.exitCode = 1; }
  }
  if (applicationExample && result.application?.id) {
    // Preserve only this run's example output, bounded to the last 64 KiB.
    // Lifecycle evidence must survive later scratch-directory maintenance.
    const logPath=path.join(scratch,'control','apps',result.application.id,'output.log');
    try {
      if(fs.existsSync(logPath)) {
        const fd=fs.openSync(logPath,'r');
        try {
          const size=fs.fstatSync(fd).size,tail=Buffer.alloc(Math.min(size,65536));
          const bytes=fs.readSync(fd,tail,0,tail.length,size-tail.length);
          fs.writeFileSync(path.join(output,'example.log'),tail.subarray(0,bytes));
        } finally {fs.closeSync(fd)}
      }
    } catch(error) {result.example_log_error=error.message}
  }
  let mayStopOwner=true;
  if(cleanupManagedEncoder){
    try{await cleanupManagedEncoder()}
    catch(error){mayStopOwner=false;result.managed_encoder_cleanup_error=error.message;result.passed=false;process.exitCode=1}
  }
  if(cleanupManagedGateway){
    try{await cleanupManagedGateway()}
    catch(error){mayStopOwner=false;result.managed_cleanup_error=error.message;result.passed=false;process.exitCode=1}
  }
  if(service){try{result.service_cleanup=await service.close()}catch(error){result.service_cleanup_error=error.message;result.passed=false;process.exitCode=1}}
  if(mayStopOwner)for (const record of children.reverse()) await stopProcess(record);
  result.finished_at = new Date().toISOString();
  result.status = result.passed ? 'passed' : 'failed';
  save();
  console.log(JSON.stringify(result));
});
