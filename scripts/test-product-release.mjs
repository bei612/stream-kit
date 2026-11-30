import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {productRelease,manifestRelease,promotionProfile,verifyInstallerAcceptance,verifyWindows11RebootAcceptance,verifyWindows11UpgradeAcceptance,verifyWindows11LanAcceptance,verifyWindows11LanForPublication} from './lib/product-release.mjs'
import {verifyCombinedEvidence,verifyLinuxInstaller,verifyLinuxRun} from './verify-windows-android-promotion.mjs'
import serviceObservation from './lib/windows-installer-service-observation.cjs'
const commit='a'.repeat(40)

test('Win11 uninstaller ownership requires the exact SCM command, start mode and account', () => {
  const expected = String.raw`"C:\Program Files\Fixture\orchestrator.exe" --config C:\ProgramData\Fixture\orchestrator.json`
  const config = [
    'SERVICE_NAME: StreamKitOrchestrator',
    '        START_TYPE         : 2   AUTO_START',
    `        BINARY_PATH_NAME   : ${expected}`,
    '        SERVICE_START_NAME : LocalSystem',
  ].join('\r\n')
  const verify = text => serviceObservation.verifyServiceConfiguration(text, expected)
  verify(config)
  assert.throws(() => verify(config.replace('orchestrator.exe','other.exe')), /does not own/)
  assert.throws(() => verify(config.replace('2   AUTO_START','3   DEMAND_START')), /automatic SCM/)
  assert.throws(() => verify(config.replace('LocalSystem','OtherAccount')), /LocalSystem ownership/)
  assert.throws(() => verify(config.replace('SERVICE_NAME: StreamKitOrchestrator','SERVICE_NAME: DifferentService')))
  assert.throws(() => verify(config+'\r\n BINARY_PATH_NAME : other'), /exactly one/)
})

test('publication requires successful installation of the exact source and bytes with automatic services',()=>{
  const manifest={commit,file:{sha256:'b'.repeat(64)}}
  const service={StartMode:'Auto',StartName:'LocalSystem',State:'Running'}
  const result={passed:true,commit,installer_source_commit:commit,installer_sha256:manifest.file.sha256,
    install_exit:0,uninstall_exit:0,admin_login:true,gateway_restarted:true,scm_restarted:true,
    defaults_preserved:true,service_removed:true,data_preserved:true,pair:{passed:true},
    service,service_after_restart:service}
  assert.doesNotThrow(()=>verifyInstallerAcceptance(manifest,result))
  for(const key of Object.keys(result)){
    const missing={...result};delete missing[key]
    assert.throws(()=>verifyInstallerAcceptance(manifest,missing),`missing ${key}`)
  }
  for(const patch of [{passed:false},{error:'failed'}, {commit:'c'.repeat(40)},
    {installer_source_commit:'c'.repeat(40)},{installer_sha256:'c'.repeat(64)},
    {install_exit:3010},{uninstall_exit:1},{scm_restarted:false},{pair:{passed:false}},
    {service:{...service,StartMode:'Manual'}},{service_after_restart:{...service,State:'Stopped'}}]){
    assert.throws(()=>verifyInstallerAcceptance(manifest,{...result,...patch}))
  }
  assert.throws(()=>verifyInstallerAcceptance(manifest,null))
})

test('stable Windows evidence requires a full clean reboot of the exact installer', () => {
  const manifest = {commit, file: {sha256: 'b'.repeat(64)}}
  const guest = {phase: 'guest_ready', build: 26300, secure_boot: true, tpm_present: true}
  const service = {StartMode: 'Auto', StartName: 'LocalSystem', State: 'Running', ProcessId: 41, DelayedAutoStart: false}
  const windows = {build: guest.build, architecture: 'X64', product_type: 1, service}
  const before = { ...windows, boot_utc: '2026-11-27T17:00:00.1234567Z' }
  const after = {
    ...windows, boot_utc: '2026-11-27T17:10:00.1234567Z',
    processes: ['orchestrator', 'sunshine', 'web_server'].map((role, index) => ({
      role, pid: 41 + index, session: index === 0 ? 0 : 1, created_utc: '2026-11-27T17:10:04.7654321Z',
    })),
  }
  const recoveredService = { ...service, ProcessId: 57 }
  const recovery = { terminated_pid: service.ProcessId, processes: after.processes.map((process, index) => ({
    ...process, pid: recoveredService.ProcessId + index, created_utc: '2026-11-27T17:10:30.7654321Z',
  })) }
  const result = {
    phase: 'completed', passed: true, exit_code: 0, commit, installer_source_commit: commit,
    installer_sha256: manifest.file.sha256, install_exit: 3010, uninstall_exit: 0,
    pre_reboot: before, post_reboot: after, pcm_frames: 96000, pcm_dropped: 0, admin_login: true,
    gateway_restarted: true, scm_restarted: true, defaults_preserved: true, service_removed: true, data_preserved: true,
    scm_crash_recovery: recovery, service_after_restart: recoveredService,
  }
  verifyWindows11RebootAcceptance(manifest, guest, result)
  verifyWindows11RebootAcceptance(manifest, guest, { ...result, install_exit: 0 })
  for (const patch of [
    {phase: 'diagnostic_completed'}, {phase: 'awaiting_reboot'}, { installer_sha256: 'c'.repeat(64) },
    { installer_source_commit: 'c'.repeat(40) }, { post_reboot: undefined },
    { post_reboot: { ...after, boot_utc: before.boot_utc } }, { post_reboot: { ...after, product_type: 3 } },
    { post_reboot: { ...after, processes: after.processes.slice(1) } },
    { post_reboot: { ...after, processes: [...after.processes.slice(0, 2), { ...after.processes[2], session: 2 }] } },
    { post_reboot: { ...after, service: { ...service, State: 'Stopped' } } },
    { post_reboot: { ...after, service: { ...service, DelayedAutoStart: true } } },
    { scm_crash_recovery: undefined }, { scm_crash_recovery: { ...recovery, terminated_pid: 99 } },
    { scm_crash_recovery: { ...recovery, processes: after.processes } }, { service_after_restart: undefined },
    { pcm_dropped: 1 }, { data_preserved: false },
  ]) {
    assert.throws(() => verifyWindows11RebootAcceptance(manifest, guest, { ...result, ...patch }))
  }
  assert.throws(() => verifyWindows11RebootAcceptance(manifest, { ...guest, secure_boot: false }, result))

  const hosted = {
    commit, installer_source_commit: commit, installer_sha256: manifest.file.sha256,
    passed: false, reboot_required: true, install_exit: 3010, uninstall_exit: 0,
    cleanup_stage: 'completed', service_removed: true, data_preserved: true,
  }
  const clean = {...result, pcm_verification: {passed: true}}
  verifyInstallerAcceptance(manifest, hosted, {guest, clean})
  assert.throws(() => verifyInstallerAcceptance(manifest, hosted))
  for (const patch of [{reboot_required: false}, {installer_sha256: 'c'.repeat(64)}, {service_removed: false}]) {
    assert.throws(() => verifyInstallerAcceptance(manifest, {...hosted, ...patch}, {guest, clean}))
  }
  for (const patch of [{installer_upgrade: {}}, {pcm_verification: {passed: false}}, {service_after_restart: undefined}]) {
    assert.throws(() => verifyInstallerAcceptance(manifest, hosted, {guest, clean: {...clean, ...patch}}))
  }

  const baseline = {
    checkpoint_sha256: 'c'.repeat(64),
    pre_reboot: {...windows, boot_utc: '2026-11-27T16:30:00Z'},
    awaiting_reboot_at: '2026-11-27T16:59:00Z',
    post_reboot: {...before, processes: after.processes.map(p => ({...p, created_utc: '2026-11-27T17:00:10Z'}))},
  }
  const upgrade = {
    baseline_commit: 'd'.repeat(40), baseline_installer_sha256: 'e'.repeat(64),
    target_installer_sha256: result.installer_sha256, baseline_exit: 3010, baseline_reboot: baseline,
    upgrade_exit: 0, baseline_start_mode: 'Manual', startup_policy_repaired: true, configuration_preserved: true,
    application_and_watch_preserved: true, watch_preserved_after_reboot: true, runtime_removed: true,
    rollback: {install_exit: 1, real_listener_conflict: true, rollback_restored_runtime: true, original_state_preserved: true},
  }
  verifyWindows11UpgradeAcceptance(manifest, guest, {...result, install_exit: 0, installer_upgrade: upgrade})
  for (const patch of [undefined, {...baseline, post_reboot: after}, {...baseline, checkpoint_sha256: ''}]) {
    assert.throws(() => verifyWindows11UpgradeAcceptance(manifest, guest, {...result, installer_upgrade: {...upgrade, baseline_reboot: patch}}))
  }
})

test('Win11 guest report retains native PCM failure measurements without exposing backend details', () => {
  const native = JSON.parse(readFileSync(new URL('../contracts/audio-devices/pair-result-v1.fixture.json', import.meta.url), 'utf8'))
  const reporter = fileURLToPath(new URL('../.github/fixtures/windows11/result-report.cjs', import.meta.url))
  const directory = mkdtempSync(join(tmpdir(), 'streamkit-win11-report-'))
  const manifestFile = join(directory, 'manifest.json')
  const resultFile = join(directory, 'result.json')
  const hash = 'b'.repeat(64)
  const backendDetail = 'private native endpoint detail'
  try {
    writeFileSync(manifestFile, JSON.stringify({commit, file: {sha256: hash}}))
    writeFileSync(resultFile, JSON.stringify({
      phase: 'failed', passed: false, commit, installer_sha256: hash,
      pcm_capture_error_kind: 'xrun',
      pcm_playback_pacing: {overruns: 2, maximum_lateness_us: 85000, time_limit_reached: false, detail: backendDetail},
      pair: {...native, passed: false, target: {...native.target, error: backendDetail}},
    }))
    const [phase, diagnostic, evidence] = execFileSync(process.execPath,
      [reporter, manifestFile, resultFile, '1', 'resume'], {encoding: 'utf8'}).trim().split(' ')
    assert.equal(phase, 'failed')
    assert.equal(diagnostic, '0')
    const decoded = Buffer.from(evidence, 'base64').toString('utf8')
    const report = JSON.parse(decoded)
    assert.equal(report.passed, false)
    assert.equal(report.pcm_frames, native.captured_frames)
    assert.equal(report.pcm_dropped, native.target.dropped_frames)
    assert.equal(report.pcm_verification.passed, false)
    assert.equal(report.pcm_verification.capture_error_kind, 'xrun')
    assert.deepEqual(report.pcm_verification.playback_pacing, {
      overruns: 2, maximum_lateness_us: 85000, time_limit_reached: false,
    })
    assert.deepEqual(report.pcm_verification.baseline, native.baseline)
    assert.deepEqual(report.pcm_verification.tone, native.tone)
    assert.deepEqual(report.pcm_verification.after_clear, native.after_clear)
    assert.equal(report.pcm_verification.target.has_error, true)
    assert.equal(decoded.includes(backendDetail), false)
  } finally {
    rmSync(resultFile, {force: true})
    rmSync(manifestFile, {force: true})
    rmdirSync(directory)
  }
})

test('stable Windows LAN evidence requires two trusted listeners and live media on both addresses', () => {
  const oldAddress = '192.168.100.10', newAddress = '192.168.100.11', clientAddress = '192.168.100.20'
  const hostname = 'windows-host.local'
  const network = {old_address: oldAddress, new_address: newAddress, client_address: clientAddress}
  const pids = {orchestrator: 101, sunshine: 102, gateway: 103}
  const guest = {passed: true, stage: 'complete', runtime_commit: commit, hostname, network,
    addresses_after: [newAddress], component_pids_before: pids, component_pids_after: pids,
    config_trust_and_watch_preserved: true, target_stopped: true}
  const phase = (address, octet) => ({resolved: `${hostname.toUpperCase()}.\t${address}`,
    listeners: [19000, 18080].map(port => ({port, address, leaf_fingerprint: Array(32).fill(octet).join(':'), obsolete_ip_absent: true})),
    media: {remote_address: address, remote_host_addresses: [address], frames: 60, audio_packets: 80}})
  const client = {passed: true, same_page_recovered: true, network,
    before: phase(oldAddress, 'AA'), after: phase(newAddress, 'BB')}
  verifyWindows11LanAcceptance({commit, lan_address_change: guest}, client)
  const manifest = {commit, file: {sha256: 'b'.repeat(64)}}
  const cleanupError = 'spawnSync powershell.exe ETIMEDOUT'
  const independent = {
    phase: 'failed', passed: false, exit_code: 1, error: cleanupError,
    cleanup_stage: 'verify_uninstaller_ownership', cleanup_error: cleanupError,
    commit, installer_source_commit: commit, installer_sha256: manifest.file.sha256, lan_address_change: guest,
  }
  verifyWindows11LanForPublication(manifest, independent, client)
  verifyWindows11LanForPublication(manifest, {...independent, phase: 'completed', passed: true, exit_code: 0, error: null}, client)
  for (const patch of [
    {installer_sha256: 'c'.repeat(64)}, {installer_source_commit: 'c'.repeat(40)},
    {uninstall_exit: 1}, {cleanup_stage: 'run_uninstaller'}, {cleanup_error: 'wrong service ownership'},
    {error: 'target failed to start'}, {lan_address_change: {...guest, target_stopped: false}},
  ]) {
    assert.throws(() => verifyWindows11LanForPublication(manifest, {...independent, ...patch}, client))
  }
  assert.throws(() => verifyWindows11RebootAcceptance(manifest, {phase: 'guest_ready', secure_boot: true, tpm_present: true}, independent))
  assert.throws(() => verifyWindows11LanAcceptance({commit}, client), /viewing link/)
  for (const patch of [{runtime_commit: 'c'.repeat(40)}, {addresses_after: [oldAddress]},
    {component_pids_after: {...pids, gateway: 104}}, {config_trust_and_watch_preserved: false}]) {
    assert.throws(() => verifyWindows11LanAcceptance({commit, lan_address_change: {...guest, ...patch}}, client))
  }
  for (const patch of [{same_page_recovered: false}, {after: phase(oldAddress, 'BB')}, {after: phase(newAddress, 'AA')},
    {after: {...client.after, listeners: client.after.listeners.slice(0, 1)}},
    {after: {...client.after, media: {...client.after.media, audio_packets: 0}}}]) {
    assert.throws(() => verifyWindows11LanAcceptance({commit, lan_address_change: guest}, {...client, ...patch}))
  }

  const movedServer = '192.168.101.11', movedClient = '192.168.101.20'
  const movedNetwork = {...network, new_address: movedServer, new_client_address: movedClient,
    subnet: '192.168.100.0/24', new_subnet: '192.168.101.0/24'}
  const source = (snapshot, address) => ({...snapshot,
    listeners: snapshot.listeners.map(listener => ({...listener, client_address: address}))})
  const movedGuest = {...guest, network: movedNetwork, addresses_before: [oldAddress], addresses_after: [movedServer],
    firewall_remote_scope: 'LocalSubnet', firewall_profiles_enabled: ['Domain', 'Private', 'Public']}
  const movedBrowser = {...client, network: movedNetwork, client_addresses_before: [clientAddress],
    client_addresses_after: [movedClient], before: source(client.before, clientAddress),
    after: source(phase(movedServer, 'BB'), movedClient)}
  verifyWindows11LanAcceptance({commit, lan_address_change: movedGuest}, movedBrowser)
  assert.throws(() => verifyWindows11LanAcceptance({commit, lan_address_change: movedGuest},
    {...movedBrowser, client_addresses_after: [clientAddress, movedClient]}), /old client address/)
  assert.throws(() => verifyWindows11LanAcceptance({commit, lan_address_change: movedGuest},
    {...movedBrowser, after: source(movedBrowser.after, clientAddress)}), /current client site/)
  assert.throws(() => verifyWindows11LanAcceptance({commit, lan_address_change: {...movedGuest,
    firewall_remote_scope: movedNetwork.subnet}}, movedBrowser), /original LAN policy/)
})

function manifests(version=''){
  const release=productRelease(commit,version)
  const base={commit,release_channel:release.channel,release_version:release.version}
  return [{...base,file:{name:`${release.prefix}-windows-amd64-setup.exe`}},{...base,installer:{file:`${release.prefix}-ubuntu24.04-amd64-setup.run`}}]
}

test('one product identity covers stable native versions and legacy preview artifacts',()=>{
  assert.deepEqual(productRelease(commit,'2.3.4'),{channel:'stable',version:'2.3.4',prefix:'stream-kit-2.3.4-aaaaaaaaaaaa',windowsVersion:'2.3.4.0'})
  assert.equal(manifestRelease({commit,release_channel:'preview'}).prefix,'stream-kit-preview-aaaaaaaaaaaa')
  for(const version of ['01.2.3','1.2','1.2.3.4','65536.0.0','1.0.0\n','../1.0.0','1.0.0;exit',null,1])assert.throws(()=>productRelease(commit,version))
  assert.throws(()=>productRelease('a'.repeat(39),'1.0.0'))
})

test('publication cannot relabel preview bytes or mix versions, source commits or filenames',()=>{
  const [windows,linux]=manifests('1.0.0')
  assert.equal(promotionProfile(windows,linux,'v1.0.0').prerelease,false)
  assert.throws(()=>promotionProfile(windows,linux,'v1.0.1'))
  assert.throws(()=>promotionProfile(windows,{...linux,commit:'b'.repeat(40)},'v1.0.0'))
  assert.throws(()=>promotionProfile(windows,{...linux,release_version:'1.0.1'},'v1.0.0'))
  assert.throws(()=>promotionProfile({...windows,file:{name:'../setup.exe'}},linux,'v1.0.0'))
  assert.throws(()=>manifestRelease({...windows,release_channel:'preview'}))
  assert.throws(()=>manifestRelease({commit,release_channel:'stable'}))
  const [oldWindows,oldLinux]=manifests()
  delete oldWindows.release_version;delete oldLinux.release_version
  assert.equal(promotionProfile(oldWindows,oldLinux,'v0.1.0-preview.20261101.4').prerelease,true)
  assert.throws(()=>promotionProfile(oldWindows,oldLinux,'v1.0.0'))
  assert.throws(()=>promotionProfile(oldWindows,oldLinux,'v1.0.0-preview.20261101.4'))
})

test('a release candidate and final release use the same immutable product version',()=>{
  const [windows,linux]=manifests('1.2.3')
  const candidate=promotionProfile(windows,linux,'v1.2.3-rc.1')
  assert.equal(candidate.publication_channel,'candidate')
  assert.equal(candidate.prerelease,true)
  assert.equal(candidate.channel,'stable','artifact metadata must remain unchanged')
  assert.equal(candidate.version,'1.2.3')
  assert.equal(promotionProfile(windows,linux,'v1.2.3').publication_channel,'stable')
  assert.equal(promotionProfile(windows,linux,'v1.2.3').prerelease,false)
  for(const tag of ['v1.2.4-rc.1','v1.2.3-rc.0','v1.2.3-rc.01','v1.2.3-rc.-1','v1.2.3-rc.1\n','v1.2.3-rc.1/other'])assert.throws(()=>promotionProfile(windows,linux,tag))
  assert.throws(()=>promotionProfile(...manifests(),'v0.1.0-rc.1'))
  assert.throws(()=>promotionProfile(windows,{...linux,commit:'b'.repeat(40)},'v1.2.3-rc.1'))
})

test('unified candidate evidence is bound to three packages and cannot satisfy the stable gate',()=>{
  const [windows,linux]=manifests('1.2.3')
  windows.file.sha256='b'.repeat(64)
  linux.installer.sha256='c'.repeat(64)
  const android={apk_sha256:'d'.repeat(64),version_code:7}
  const tag='v1.2.3-rc.1'
  const evidence='docs/evidence/candidate-observations.json'
  const checks=Object.fromEntries(['hosted_maintenance_rollback','isolated_lan_migration','android_upgrade',
    'android_input_lifecycle','android_media_input_audio','dependency_review','cleanup_verified']
    .map(key=>[key,{passed:true,evidence}]))
  const gate={tag,source_commit:commit,installer_sha256:windows.file.sha256,
    linux_installer_sha256:linux.installer.sha256,apk_sha256:android.apk_sha256,android_version_code:7,checks}
  const load=file=>{
    if(file===`docs/evidence/windows11-android-candidate-${tag.slice(1)}.json`)return gate
    if(file===evidence)return {source_commit:commit,passed:true}
    throw Error('Missing stable acceptance')
  }
  assert.equal(verifyCombinedEvidence(windows,android,tag,linux,load).prerelease,true)
  assert.throws(()=>verifyCombinedEvidence(windows,android,'v1.2.3',linux,load),/Missing stable acceptance/)
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,undefined,load),/requires the Ubuntu installer/)
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,{installer:{sha256:'e'.repeat(64)}},load),/Ubuntu release evidence/)
  assert.throws(()=>verifyCombinedEvidence(windows,{...android,version_code:8},tag,linux,load))
  delete checks.android_input_lifecycle
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,linux,load),/android_input_lifecycle/)
})

test('the unified stable release requires its own tag, Ubuntu installer and Android input lifecycle evidence',()=>{
  const [windows,linux]=manifests('1.2.3')
  windows.file.sha256='b'.repeat(64)
  linux.installer.sha256='c'.repeat(64)
  const android={apk_sha256:'d'.repeat(64),version_code:7}
  const tag='v1.2.3', evidence='docs/evidence/stable-observations.json'
  const checks=Object.fromEntries(['windows11_install','service_recovery','maintenance_rollback',
    'lan_migration','android_upgrade','android_input_lifecycle','android_media_input_audio','dependency_review','cleanup_verified']
    .map(key=>[key,{passed:true,evidence}]))
  const gate={tag,source_commit:commit,installer_sha256:windows.file.sha256,
    linux_installer_sha256:linux.installer.sha256,apk_sha256:android.apk_sha256,android_version_code:7,checks}
  const loadWith=(record)=>file=>{
    if(file==='docs/evidence/windows11-android-release-1.2.3.json')return record
    assert.equal(file,evidence)
    return {source_commit:commit,passed:true}
  }
  assert.equal(verifyCombinedEvidence(windows,android,tag,linux,loadWith(gate)).prerelease,false)
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,linux,loadWith({...gate,tag:tag+'-rc.1'})),/publication tag/)
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,undefined,loadWith(gate)),/requires the Ubuntu installer/)
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,linux,loadWith({...gate,linux_installer_sha256:'e'.repeat(64)})),/Ubuntu release evidence/)
  delete checks.android_input_lifecycle
  assert.throws(()=>verifyCombinedEvidence(windows,android,tag,linux,loadWith(gate)),/android_input_lifecycle/)
})

test('the Ubuntu payload must match the Windows source, platform and actual bytes',()=>{
  const [windows,other]=manifests('1.2.3')
  const digest='c'.repeat(64)
  const linux={...other,platform:'linux',architecture:'amd64',distribution:'ubuntu-24.04',payload_profile:'runtime',
    installer:{...other.installer,sha256:digest}}
  verifyLinuxInstaller(windows,linux,'v1.2.3',file=>{
    assert.equal(file,other.installer.file)
    return digest
  })
  assert.throws(()=>verifyLinuxInstaller(windows,linux,'v1.2.3',()=> 'd'.repeat(64)),/bytes/)
  for(const change of [{commit:'b'.repeat(40)}, {architecture:'arm64'}, {distribution:'ubuntu-22.04'},
    {payload_profile:'test'}, {installer:{...linux.installer,file:'../setup.run'}}]){
    let read=false
    assert.throws(()=>verifyLinuxInstaller(windows,{...linux,...change},'v1.2.3',()=>{read=true;return digest}))
    assert.equal(read,false)
  }
})

test('a frozen Ubuntu build must use the matching version branch and original source commit',()=>{
  const repository='bei612/stream-kit'
  const run={id:123,status:'completed',conclusion:'success',head_repository:{full_name:repository},
    path:'.github/workflows/linux-sunshine-build.yml',head_branch:'release/1.2.3',
    event:'workflow_dispatch',head_sha:commit}
  const jobs={jobs:[{name:'Source-built Linux unified installer',status:'completed',conclusion:'success',
    head_sha:commit,run_id:123}]}
  verifyLinuxRun(run,jobs,repository,'123',commit,'v1.2.3')
  verifyLinuxRun(run,jobs,repository,'123',commit,'v1.2.3-rc.1')
  assert.throws(()=>verifyLinuxRun(run,jobs,repository,'123',commit,'v1.2.4'))
  assert.throws(()=>verifyLinuxRun(run,jobs,repository,'123','b'.repeat(40),'v1.2.3'),/release source/)
  assert.throws(()=>verifyLinuxRun({...run,event:'push'},jobs,repository,'123',commit,'v1.2.3'))
  assert.throws(()=>verifyLinuxRun({...run,head_repository:{full_name:'fork/stream-kit'}},jobs,repository,'123',commit,'v1.2.3'))
  verifyLinuxRun({...run,head_branch:'main',event:'push'},jobs,repository,'123',commit,'preview')
  assert.throws(()=>verifyLinuxRun({...run,head_branch:'main'},jobs,repository,'123',commit,'preview'))
  assert.throws(()=>verifyLinuxRun({...run,event:'push'},jobs,repository,'123',commit,'preview'))
})
