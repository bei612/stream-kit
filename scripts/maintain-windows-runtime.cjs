// Shared by setup's embedded upgrade executable and the operator diagnostic CLI.
// Replaces complete, verified components while preserving the service and data.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const sea = require('node:sea');
const {setTimeout: delay} = require('node:timers/promises');

const components = ['orchestrator', 'media-gateway', 'sunshine'];
const manifestName = 'platform-manifest.json';
const runtimeEntries = [...components, manifestName, 'README.md'];
const runtimeBudget = 2 * 1024 ** 3;
const databaseSuffixes = ['', '-wal', '-shm'];
const windowsRebootRequired = 3010;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function maintenanceLockModule() {
  if (!sea.isSea()) return require('./lib/windows-maintenance-lock.cjs');
  const embedded = {exports: {}};
  const initialize = require('node:vm').compileFunction(
    sea.getAsset('windows-maintenance-lock.cjs', 'utf8'), ['require', 'module']);
  initialize(require, embedded);
  return embedded.exports;
}

function installedOrigin(server) {
  const match = /^(\[[^\]]+\]|[^:]*):([0-9]{1,5})$/.exec(server.bind_address);
  assert.ok(match, 'Invalid installed control listener');
  const [, bind, port] = match;
  assert.ok(Number(port) > 0 && Number(port) <= 65535, 'Invalid installed control port');
  const host = ({'':'127.0.0.1', '0.0.0.0':'127.0.0.1', '[::]':'[::1]'})[bind] ?? bind;
  assert.ok(['127.0.0.1', '[::1]', 'localhost'].includes(host.toLowerCase()),
    'The installed management listener must be reachable on loopback');
  return new URL((server.tls_cert ? 'https' : 'http') + '://' + host + ':' + port + '/');
}

function compareInstallerVersions(installed, incoming) {
  const parse = version => {
    const match = /^(\d+)\.(\d+)\.(\d+)(-[a-zA-Z0-9.-]+)?$/.exec(version);
    assert.ok(match, 'Invalid installed or target product version');
    return [...match.slice(1, 4).map(Number), match[4] ? 0 : 1];
  };
  const previous = parse(installed);
  const target = parse(incoming);
  for (let index = 0; index < target.length; index++) {
    if (target[index] !== previous[index]) return target[index] - previous[index];
  }
  return 0;
}

function hash(file) {
  const digest=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),fd=fs.openSync(file,'r');
  try{assert.ok(fs.fstatSync(fd).isFile(),'Expected a regular maintenance file');let count;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0)digest.update(buffer.subarray(0,count));}
  finally{fs.closeSync(fd);}
  return digest.digest('hex');
}
const quote = value => "'" + value.replaceAll("'", "''") + "'";
// Existing absolute Windows filenames cannot contain quotes or end with a
// separator. For this restricted input, this matches Go ComposeCommandLine.
function commandPath(file) {
  assert.ok(path.isAbsolute(file) && !/["\r\n]/.test(file) && !/[\\/]$/.test(file),'Invalid service file path');
  return /[ \t]/.test(file) ? '"'+file+'"' : file;
}
function inside(base, target) {
  const full = path.resolve(target), relative = path.relative(base, full);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Path outside maintenance boundary');
  return full;
}
function ordinary(target) {
  const full = path.resolve(target), stat = fs.lstatSync(full);
  if (stat.isSymbolicLink() || fs.realpathSync(full).toLowerCase() !== full.toLowerCase()) throw Error('Linked maintenance path');
  return full;
}
function inventory(directory, limit) {
  const entries = new Map(); let bytes = 0;
  function visit(folder) {
    ordinary(folder);
    for (const item of fs.readdirSync(folder, {withFileTypes:true})) {
      const file = ordinary(inside(directory, path.join(folder,item.name)));
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) {
        bytes += fs.statSync(file).size;
        if (bytes > limit || entries.size >= 20000) throw Error('Maintenance inventory budget exceeded');
        entries.set(path.relative(directory,file), hash(file));
      } else throw Error('Special maintenance entry');
    }
  }
  visit(directory); return entries;
}
// Native service start owns a 60 s SCM wait followed by a 90 s readiness
// deadline. The caller must let it report its result before its own watchdog.
const serviceStartTimeout = 180000;
function execute(executable, args, cwd, timeout=90000) {
  const started=Date.now();
  try { return cp.execFileSync(executable,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout,maxBuffer:4<<20}); }
  catch (error) {
    // Do not include arguments, stdout or stderr: other maintenance commands
    // operate on credentials and protected deployment state.
    const failure=Error(`${path.basename(executable)} command failed (${error.code==='ETIMEDOUT'?'timeout':`exit ${error.status ?? 'unknown'}`})`);
    failure.commandFailure={executable:path.basename(executable),exit_code:error.status??null,
      code:error.code??null,signal:error.signal??null,elapsed_ms:Date.now()-started,timeout_ms:timeout};
    throw failure;
  }
}
const shell = script => execute(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script]);
const accessControl = (args, cwd) => execute(path.join(process.env.SystemRoot,'System32/icacls.exe'), args, cwd);

function requireProtectedProgramDirectory(directory) {
  assert.match(directory, /^[a-z]:\\/i, 'Program directory must be on a local drive');
  // Check effective grants on the ancestor path as well as grants that the
  // program directory can pass to a newly created staging directory.
  const issue = shell(`
    $trusted = @('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464');
    $folder = ${quote(directory)};
    $program = $true;
    $depth = 0;
    $sections = [Security.AccessControl.AccessControlSections]'Owner,Access';
    try {
      while ($null -ne $folder) {
        $acl = [IO.Directory]::GetAccessControl($folder, $sections);
        $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0);
        if ($null -eq $descriptor.DiscretionaryAcl) { "Missing directory DACL at parent depth $depth"; return }
        if ($descriptor.Owner.Value -notin $trusted) { "Non-privileged directory owner at parent depth $depth"; return }
        $mask = if ($program) {
          [Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership';
        } else {
          [Security.AccessControl.FileSystemRights]'Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership';
        };
        $mask = [int]$mask -bor 0x50000000; # generic write and all-access grants
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
          if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue };
          if (($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and
              (!$program -or $rule.IdentityReference.Value -eq 'S-1-3-0')) { continue };
          if ([int]$rule.FileSystemRights -band $mask) {
            "Write or replacement grant to another identity at parent depth $depth"; return
          };
        };
        $parent = [IO.Directory]::GetParent($folder);
        $folder = if ($null -ne $parent) { $parent.FullName } else { $null };
        $program = $false;
        $depth++;
      }
    } catch {
      "Unable to read Windows directory security at parent depth $depth ($($_.Exception.GetType().Name), $($_.FullyQualifiedErrorId))";
    }
  `).trim();
  if (issue) throw Error(`Unsafe Windows installation path: ${issue}`);
}

function verifyReleasePayload(directory, commit, expectedDigest) {
  const file = ordinary(inside(directory, path.join(directory, manifestName)));
  const maxManifestBytes = 4 * 1024 ** 2;
  const descriptor = fs.openSync(file, 'r');
  let manifestBytes;
  try {
    const stat = fs.fstatSync(descriptor);
    assert.ok(stat.isFile() && stat.size <= maxManifestBytes, 'Expected a bounded platform manifest');
    const buffer = Buffer.alloc(stat.size + 1);
    const bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, 0);
    assert.equal(bytesRead, stat.size, 'Platform manifest changed during verification');
    manifestBytes = buffer.subarray(0, bytesRead);
  } finally {
    fs.closeSync(descriptor);
  }
  assert.equal(crypto.createHash('sha256').update(manifestBytes).digest('hex'), expectedDigest,
    'Platform manifest does not match the trusted installer release digest');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.commit, commit);
  assert.equal(manifest.platform, 'windows');
  assert.equal(manifest.architecture, 'amd64');
  assert.deepEqual(fs.readdirSync(directory).sort(), [...runtimeEntries].sort(), 'Candidate must contain only the runtime payload');
  assert.deepEqual(manifest.components, components.map(component => ({component, commit, manifest_path: `${component}/bundle-manifest.json`})));
  const actual = inventory(directory, runtimeBudget);
  assert.equal(actual.get(manifestName), expectedDigest, 'Platform manifest changed during verification');
  actual.delete(manifestName);
  for (const {path: name, sha256} of manifest.files) {
    const relative = name.split('/').join(path.sep);
    assert.ok(actual.has(relative) && actual.get(relative) === sha256, `Release payload file does not match: ${name}`);
    actual.delete(relative);
  }
  assert.equal(actual.size, 0, 'Release payload has unlisted files');
}

function copyTree(source, target, limit) {
  const original = inventory(source,limit);
  assert.ok(!fs.existsSync(target),'Backup/staging destination already exists');
  fs.cpSync(source,target,{recursive:true,force:false,errorOnExist:true});
  assert.deepEqual(inventory(target,limit),original,'Copied files differ');
}

function runtimeInventory(root) {
  const result = new Map();
  for (const entry of runtimeEntries) {
    const target = ordinary(inside(root, path.join(root, entry)));
    result.set(entry, components.includes(entry) ? inventory(target, runtimeBudget) : hash(target));
  }
  return result;
}

function snapshotDatabase(database, directory) {
  const snapshot = new Map();
  for (const suffix of databaseSuffixes) {
    const source = database + suffix;
    if (suffix && !fs.existsSync(source)) continue;
    const saved = path.join(directory, 'database' + suffix);
    const digest = hash(ordinary(source));
    fs.copyFileSync(source, saved, fs.constants.COPYFILE_EXCL);
    assert.equal(hash(saved), digest, 'Cold database snapshot does not match the original');
    snapshot.set(suffix, digest);
  }
  return snapshot;
}

function restoreDatabase(database, directory, snapshot, move) {
  assert.ok(snapshot.has(''), 'Cold database snapshot is missing the primary database');
  for (const [suffix, digest] of snapshot) {
    assert.equal(hash(ordinary(path.join(directory, 'database' + suffix))), digest, 'Cold database snapshot changed during maintenance');
  }
  for (const suffix of databaseSuffixes) {
    const current = database + suffix;
    if (fs.existsSync(current)) move(current, path.join(directory, 'failed-database' + suffix));
    if (snapshot.has(suffix)) {
      fs.copyFileSync(path.join(directory, 'database' + suffix), current, fs.constants.COPYFILE_EXCL);
      assert.equal(hash(current), snapshot.get(suffix), 'Restored database file does not match the cold snapshot');
    }
  }
}

// Sunshine's Windows appdata() always resolves to <executable>/config, even
// when all state is explicitly redirected to ProgramData. Fresh installation
// creates this empty bootstrap directory while provisioning credentials as
// administrator. A payload-only maintenance copy must establish it too, before
// the unprivileged desktop worker starts. Never import legacy local state.
function rendererBootstrap(root, create=false) {
  const component=ordinary(inside(root,path.join(root,'sunshine')));
  const directory=inside(component,path.join(component,'config'));
  if(!fs.existsSync(directory)){
    if(create)fs.mkdirSync(directory);
    return;
  }
  ordinary(directory);
  assert.ok(fs.statSync(directory).isDirectory(),'Renderer bootstrap must be a directory');
  assert.equal(fs.readdirSync(directory).length,0,'Renderer has local state; migrate it explicitly before component maintenance');
}

function endpointPolicyVersion(directory) {
  const manifest=read(path.join(directory,'orchestrator/bundle-manifest.json'));
  const version=manifest.windows_endpoint_policy_version === undefined ? 1 : manifest.windows_endpoint_policy_version;
  assert.ok(version===1 || version===2,'Unsupported Windows endpoint policy version');
  return version;
}

class RuntimeMaintenance {
  constructor(options) {
    assert.equal(process.platform,'win32','Windows runtime maintenance only');
    this.options = options;
    this.root = ordinary(options['--program-dir']);
    this.data = ordinary(options['--data-dir']);
    this.source = ordinary(options['--platform']);
    for (const [a,b] of [[this.root,this.data],[this.source,this.root],[this.source,this.data]]) {
      const relative=path.relative(a,b), reverse=path.relative(b,a);
      const external=value=>value==='..'||value.startsWith('..'+path.sep)||path.isAbsolute(value);
      assert.ok(relative && reverse && external(relative) && external(reverse),'Maintenance roots overlap');
    }
    this.fromInstaller = options['--origin'] === 'auto';
    if (!this.fromInstaller) {
      this.origin = new URL(options['--origin']);
      assert.ok(this.origin.protocol==='https:' && ['127.0.0.1','localhost','[::1]'].includes(this.origin.hostname)
        && this.origin.pathname==='/' && !this.origin.username && !this.origin.password && !this.origin.search && !this.origin.hash,'Expected local HTTPS origin');
    }
    assert.match(options['--expected-commit'],/^[a-f0-9]{40}$/);
    assert.match(options['--expected-platform-sha256'],/^[a-f0-9]{64}$/, 'Expected the platform SHA-256 from the trusted installer manifest');
    this.resultFile = path.resolve(options['--result']);
    ordinary(path.dirname(this.resultFile));
    assert.ok(!fs.existsSync(this.resultFile),'Result must be a new file');
    for(const base of [this.root,this.data,this.source]){
      const relative=path.relative(base,this.resultFile);
      assert.ok(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative),'Result must be outside deployment and candidate directories');
    }
    this.binary = path.join(this.root,'orchestrator/orchestrator.exe');
    this.configFile = inside(this.data,path.join(this.data,'orchestrator.json'));
    this.moved = [];
    this.report = {schema_version:1,success:false,apply:!!options['--apply'],source:options['--expected-commit'],
      expected_platform_sha256:options['--expected-platform-sha256'],started_at:new Date().toISOString(),trust_changed:false,network_changed:false};
  }
  save(step, flag='w') { this.report.step=step; fs.writeFileSync(this.resultFile,JSON.stringify(this.report,null,2)+'\n',{flag}); }
  move(from,to,base) {
    inside(base,from); inside(base,to); ordinary(from); ordinary(path.dirname(to));
    assert.ok(!fs.existsSync(to),'Move destination already exists');
    fs.renameSync(from,to);
  }
  service(requireAutomatic = !this.fromInstaller) {
    const value=JSON.parse(shell('Get-CimInstance Win32_Service -Filter "Name=\'StreamKitOrchestrator\'" | Select-Object PathName,StartMode,StartName,State,ProcessId | ConvertTo-Json -Compress'));
    assert.equal(value.PathName.toLowerCase(),(commandPath(this.binary)+' --config '+commandPath(this.configFile)).toLowerCase(),'Service does not belong to selected deployment');
    if (requireAutomatic) assert.equal(value.StartMode,'Auto');
    assert.equal(value.StartName,'LocalSystem');
    return value;
  }
  api(route, method='GET', body, authenticate=true) {
    return new Promise((resolve,reject)=>{
      const transport = this.origin.protocol === 'https:' ? https : http;
      const request=transport.request(new URL('/api/v1'+route,this.origin),{ca:this.ca,method,timeout:10000,
        headers:{'Content-Type':'application/json',...(authenticate?{Authorization:'Bearer '+this.token}:{})}},response=>{
        let text='';
        response.on('error',reject);
        response.on('data',part=>{text+=part;if(text.length>4<<20)request.destroy(Error('Management response exceeded budget'));});
        response.on('end',()=>{try{assert.equal(response.statusCode,200,'Management request failed');const value=JSON.parse(text);assert.equal(value.status,'ok');resolve(value.data);}catch{reject(Error('Management request failed: '+route));}});
      });
      request.on('error',()=>reject(Error('Local management request failed')));
      request.on('timeout',()=>request.destroy(Error('Management timeout')));
      if(body)request.write(JSON.stringify(body));request.end();
    });
  }
  async requireIdle() {
    const [apps,media,archives]=await Promise.all([this.api('/apps'),this.api('/media-control'),this.api('/apps/upload-status')]);
    assert.ok(apps.every(app=>!['running','starting','stopping'].includes(app.status)),'Stop active applications before maintenance');
    assert.ok(media.reachable && media.observations_valid && !Object.values(media.observations||{}).some(value=>value.upstream_active),'Media is active or unavailable');
    assert.equal(archives.uploading,false,'Wait for the active application archive to finish uploading and extracting');
    return apps.map(app=>app.id).sort();
  }
  verifyNativeCandidate(directory) {
    // Use the installed verifier, never an executable from the external payload.
    execute(this.binary, ['verify-platform', directory], path.dirname(this.binary));
    for (const component of components) {
      assert.equal(read(path.join(directory, component, 'bundle-manifest.json')).commit, this.report.source);
    }
  }
  async validate() {
    this.save('authenticating_payload');
    verifyReleasePayload(this.source, this.report.source, this.report.expected_platform_sha256);
    this.save('checking_program_directory');
    this.service();
    requireProtectedProgramDirectory(this.root);
    this.save('validating');
    this.verifyNativeCandidate(this.source);
    this.report.source_payload_verified = true;
    if (this.fromInstaller) {
      const installed = read(path.join(this.root, manifestName));
      const incoming = read(path.join(this.source, manifestName));
      assert.ok(compareInstallerVersions(installed.release_version, incoming.release_version) >= 0,
        'The installer cannot downgrade an installed release');
      this.report.previous_version = installed.release_version;
      this.report.target_version = incoming.release_version;
    }
    this.previousAudioPolicy=endpointPolicyVersion(this.root);
    assert.ok(endpointPolicyVersion(this.source)>=this.previousAudioPolicy,'Windows endpoint policy cannot be downgraded by runtime maintenance');
    rendererBootstrap(this.root);
    rendererBootstrap(this.source);
    this.configBytes=fs.readFileSync(this.configFile);this.config=JSON.parse(this.configBytes.toString('utf8').replace(/^\uFEFF/,''));
    if (this.fromInstaller) this.origin = installedOrigin(this.config.server);
    for(const [key,folder,file] of [['sunshine','sunshine','sunshine.exe'],['web_server','media-gateway','web-server.exe']]){
      assert.equal(path.resolve(this.config.components[key].exe_path).toLowerCase(),path.join(this.root,folder,file).toLowerCase(),'External component paths require separate deployment maintenance');
    }
    this.db=ordinary(inside(this.data,this.config.storage.db_path));
    this.trust=new Map();
    for(const file of [this.config.server.tls_cert,this.config.server.tls_key,this.config.server.lan_tls?.ca_cert,this.config.server.lan_tls?.ca_key].filter(Boolean)){
      ordinary(inside(this.data,file));this.trust.set(file,hash(file));
    }
    if(this.config.server.lan_tls?.ca_cert)this.ca=fs.readFileSync(this.config.server.lan_tls.ca_cert);
    else if (this.fromInstaller && this.config.server.tls_cert)
      this.ca=fs.readFileSync(this.config.server.tls_cert);
    const login=await this.api('/login','POST',{username:this.config.server.username,password:this.config.server.password},false);
    assert.ok(login.token);this.token=login.token;
    this.apps=await this.requireIdle();
    const health=await this.api('/health');this.report.previous_source=health.commit;
    if (this.fromInstaller) {
      assert.equal(health.commit, read(path.join(this.root, manifestName)).commit,
        'Running service and installed platform identities differ');
      this.report.management_origin = this.origin.href;
    }
    this.report.previous_components=Object.fromEntries(components.map(component=>[component,read(path.join(this.root,component,'bundle-manifest.json')).commit]));
    execute(this.binary,['verify-bundle',path.dirname(this.binary)],path.dirname(this.binary));
    this.health=health;
    for(const folder of ['gateway','sunshine'])inventory(path.join(this.data,folder),512<<20);
  }
  async waitReady(commit) {
    const until=Date.now()+90000;
    while(Date.now()<until){
      try{const health=await this.api('/health');if(health.commit===commit&&['sunshine','web_server'].every(key=>health.components?.[key]?.status==='running')){assert.equal(this.service(true).State,'Running');return health;}}catch{}
      await delay(1000);
    }
    throw Error('Control, desktop worker and native components did not recover');
  }
  async verifyDeploymentState() {
    const apps = await this.api('/apps');
    assert.deepEqual(apps.map(app => app.id).sort(), this.apps, 'Application identities changed');
    assert.ok(fs.readFileSync(this.configFile).equals(this.configBytes), 'Maintenance must preserve configuration');
    // Managed leaves can renew during startup. The deployment CA and all private
    // keys must match, and the current leaf must still verify under that CA.
    for (const [file, digest] of this.trust) {
      if (file === this.config.server.tls_cert && this.config.server.lan_tls?.ca_cert) continue;
      assert.equal(hash(file), digest, 'Deployment trust or private key changed');
    }
    if (this.config.server.lan_tls?.ca_cert) {
      const leaf = new crypto.X509Certificate(fs.readFileSync(this.config.server.tls_cert));
      const ca = new crypto.X509Certificate(fs.readFileSync(this.config.server.lan_tls.ca_cert));
      const key = crypto.createPrivateKey(fs.readFileSync(this.config.server.tls_key));
      assert.ok(!leaf.ca && leaf.checkIssued(ca) && leaf.verify(ca.publicKey) && leaf.checkPrivateKey(key), 'Renewed leaf changed issuer or key');
      assert.ok(Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now(), 'Renewed leaf validity is invalid');
      this.report.leaf_renewed = hash(this.config.server.tls_cert) !== this.trust.get(this.config.server.tls_cert);
    }
  }
  stop() {
    // SCM owns process teardown. Never terminate other sessions by process name.
    this.service();
    // Capture process objects before stop, so PID reuse cannot cause us to
    // wait on an unrelated replacement. This works during partial replacement
    // too, when orchestrator.exe may temporarily be in the rollback directory.
    const ownedRoots=components.map(component=>quote(path.join(this.root,component)+path.sep)).join(',');
    shell("$prefixes=@("+ownedRoots+");$owned=@(Get-Process | Where-Object {$candidate=$_.Path;$candidate -and @($prefixes | Where-Object {$candidate.StartsWith($_,[StringComparison]::OrdinalIgnoreCase)}).Count});"+
      "if((Get-Service StreamKitOrchestrator).Status -ne 'Stopped'){Stop-Service StreamKitOrchestrator};"+
      "(Get-Service StreamKitOrchestrator).WaitForStatus('Stopped',[TimeSpan]::FromSeconds(45));if($owned.Count){$owned|Wait-Process -Timeout 45}");
  }
  async startService() {
    if (this.fromInstaller)
      execute(this.binary,['service','install','--config',this.configFile],path.dirname(this.binary),serviceStartTimeout);
    execute(this.binary,['service','start','--config',this.configFile],path.dirname(this.binary),serviceStartTimeout);
  }
  async apply() {
    const stamp=Date.now()+'-'+crypto.randomBytes(3).toString('hex');
    const stagingDirectory=fs.mkdtempSync(path.join(this.root,'.maintenance-incoming-'));
    this.stage=inside(this.root,path.join(stagingDirectory,'payload'));
    this.backup=inside(this.root,path.join(this.root,'.maintenance-previous-'+stamp));
    this.state=inside(this.data,path.join(this.data,'runtime-maintenance-'+stamp));
    this.report.staging_directory=stagingDirectory;
    this.save('staging_payload');
    const administrators = '*S-1-5-32-544';
    accessControl([stagingDirectory,'/setowner',administrators]);
    accessControl([stagingDirectory,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F',
      administrators+':(OI)(CI)F','*S-1-5-32-545:(OI)(CI)RX']);
    requireProtectedProgramDirectory(stagingDirectory);
    copyTree(this.source,this.stage,runtimeBudget);
    rendererBootstrap(this.stage,true);
    accessControl([this.stage,'/setowner',administrators,'/t','/q']);
    verifyReleasePayload(this.stage, this.report.source, this.report.expected_platform_sha256);
    this.verifyNativeCandidate(this.stage);
    this.report.staged_payload_verified = true;
    this.candidateAudioPolicy=endpointPolicyVersion(this.stage);
    assert.ok(this.candidateAudioPolicy>=this.previousAudioPolicy,'Windows endpoint policy cannot be downgraded by runtime maintenance');
    this.save('checking_staged_configuration');
    execute(path.join(this.stage,'orchestrator/orchestrator.exe'),['check-config','--config',this.configFile],this.stage);
    execute(path.join(this.stage,'media-gateway/web-server.exe'),['--config-path',path.join(this.data,'gateway/config.json'),'config','check'],this.stage);
    this.report.staged_configuration_verified = true;
    // Verify that native preflight released its files before stopping the
    // installed service. Antivirus/file locks must fail while it still runs.
    const moveCheck=this.stage+'-move-check';
    this.move(this.stage,moveCheck,this.root);this.move(moveCheck,this.stage,this.root);
    fs.mkdirSync(this.backup);fs.mkdirSync(this.state);
    accessControl([this.state,'/inheritance:r','/grant:r','*S-1-5-18:(OI)(CI)F',administrators+':(OI)(CI)F']);
    this.report.runtime_backup=this.backup;this.report.state_backup=this.state;
    assert.deepEqual(await this.requireIdle(),this.apps);
    assert.ok(fs.readFileSync(this.configFile).equals(this.configBytes),'Configuration changed during preflight');
    this.previousRuntime = runtimeInventory(this.root);
    this.save('stopping_service');this.stopped=true;this.stop();
    // Cold state snapshot after all owners exited. Keep app archives/external
    // application directories in place; no unbounded deployment-wide copy.
    fs.copyFileSync(this.configFile,path.join(this.state,'orchestrator.json'));
    let trustIndex=0;
    for(const file of this.trust.keys())fs.copyFileSync(file,path.join(this.state,'trust-'+trustIndex++));
    this.databaseSnapshot = snapshotDatabase(this.db, this.state);
    for(const folder of ['gateway','sunshine']){
      accessControl([folder,'/save',path.join(this.state,folder+'-acl.txt'),'/t','/q'],this.data);
      copyTree(path.join(this.data,folder),path.join(this.state,folder),512<<20);
    }
    this.save('replacing_runtime');
    for(const name of runtimeEntries){
      const current=path.join(this.root,name);
      this.move(current,path.join(this.backup,name),this.root);this.moved.push(name);
      this.move(path.join(this.stage,name),current,this.root);
    }
    fs.rmdirSync(this.stage);fs.rmdirSync(stagingDirectory);
    execute(this.binary,['verify-platform',this.root],path.dirname(this.binary));
    if(this.candidateAudioPolicy!==this.previousAudioPolicy){
      this.save('preparing_audio_policy');
      this.audioPolicyMayHaveChanged=true;
      execute(this.binary,['audio-driver','prepare','--config',this.configFile],path.dirname(this.binary),serviceStartTimeout);
      this.report.audio_policy_migrated=true;
    }
    this.save('starting_service');this.started=true;
    await this.startService();
    await this.waitReady(this.report.source);
    await this.verifyDeploymentState();
    this.service(true);
    this.report.automatic_service_verified = true;
    this.report.scope='Complete runtime maintenance; original installer/uninstaller and signed drivers retained. Not a fresh installer acceptance.';
    const oldRecord=path.join(this.root,'control-maintenance.json');
    if(fs.existsSync(oldRecord))this.move(oldRecord,path.join(this.backup,'control-maintenance.json'),this.root);
    this.report.success=true;this.report.finished_at=new Date().toISOString();
    this.save('complete');
  }
  async rollback() {
    if(!this.stopped)return;
    this.save('rolling_back');
    this.stop();
    for(const name of [...this.moved].reverse()){
      const current=path.join(this.root,name);
      if(fs.existsSync(current))this.move(current,path.join(this.backup,'failed-'+name),this.root);
      this.move(path.join(this.backup,name),current,this.root);
    }
    assert.deepEqual(runtimeInventory(this.root), this.previousRuntime, 'Restored runtime differs from its pre-maintenance inventory');
    if(this.started){
      fs.copyFileSync(path.join(this.state,'orchestrator.json'),this.configFile);
      let trustIndex=0;
      for(const file of this.trust.keys())fs.copyFileSync(path.join(this.state,'trust-'+trustIndex++),file);
      restoreDatabase(this.db, this.state, this.databaseSnapshot, (source, target) => this.move(source, target, this.data));
      for(const folder of ['gateway','sunshine']){
        this.move(path.join(this.data,folder),path.join(this.state,'failed-'+folder),this.data);
        copyTree(path.join(this.state,folder),path.join(this.data,folder),512<<20);
        accessControl([this.data,'/restore',path.join(this.state,folder+'-acl.txt'),'/q']);
      }
    }
    const oldRecord=path.join(this.backup,'control-maintenance.json');
    if(fs.existsSync(oldRecord))this.move(oldRecord,path.join(this.root,'control-maintenance.json'),this.root);
    this.report.rollback_files_restored=true;
    if(this.audioPolicyMayHaveChanged){
      this.save('restoring_legacy_audio_policy');
      const candidate=path.join(this.backup,'failed-orchestrator','orchestrator.exe');
      try{
        execute(candidate,['audio-driver','restore-legacy-policy','--config',this.configFile],path.dirname(candidate),serviceStartTimeout);
      }catch(error){
        if(error.commandFailure?.exit_code===windowsRebootRequired){
          this.report.rollback_restart_required=true;
          this.report.original_service_start_mode=this.service().StartMode;
        }
        throw error;
      }
      this.report.audio_policy_rolled_back=true;
    }
    this.save('starting_restored_service');
    await this.startService();
    await this.waitReady(this.report.previous_source);
    await this.verifyDeploymentState();
    this.report.rollback=true;
  }
  async run() {
    this.save('checking_privileges','wx');
    let release;
    try{
      assert.equal(shell('[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)').trim(),'True','Use an elevated maintenance terminal');
      this.save('acquiring_lock');
      const {lockWindowsMaintenance} = maintenanceLockModule();
      release=await lockWindowsMaintenance();
      await this.validate();
      if (this.fromInstaller && this.report.previous_source === this.report.source) {
        await this.startService();
        await this.waitReady(this.report.source);
        this.report.automatic_service_verified = true;
        this.report.success = true;
        this.save('already_current');
      }
      else if(this.options['--apply'])await this.apply();
      else{this.report.success=true;this.save('preflight_complete');}
    }catch(error){
      this.report.success=false;
      this.report.error=error.message;
      this.report.failed_step=this.report.step;
      if(error.commandFailure)this.report.command_failure=error.commandFailure;
      if(this.report.failed_step==='preparing_audio_policy'&&error.commandFailure?.exit_code===windowsRebootRequired)
        this.report.upgrade_audio_restart_required=true;
      if(this.started){
        try{
          const health=await this.api('/health');
          this.report.failed_health={commit:health.commit,components:Object.fromEntries(
            Object.entries(health.components||{}).map(([name,value])=>[name,{status:value.status,pid:value.pid,crash_count:value.crash_count}]))};
        }catch{this.report.failed_health={unavailable:true};}
      }
      try{await this.rollback();}catch(rollbackError){
        this.report.rollback=false;
        this.report.rollback_failed_step=this.report.step;
        this.report.rollback_error=this.report.rollback_restart_required
          ? 'Windows requires a restart to finish restoring the previous audio policy. Original files are restored; service readiness is pending.'
          : rollbackError.message;
        if(rollbackError.commandFailure)this.report.rollback_command_failure=rollbackError.commandFailure;
      }
      this.save('failed');throw Error('Runtime maintenance failed; inspect the result file');
    }finally{
      if(release)await release();
    }
  }
}

function installerRestartRecovery(report) {
  if (report.success || report.rollback_files_restored !== true) return null;
  if (report.rollback_restart_required === true) return 'restore-pending-restart';
  if (report.upgrade_audio_restart_required === true && report.rollback === true) return 'retry-after-restart';
  return null;
}

async function main() {
  const options={};
  const required=['--platform','--program-dir','--data-dir','--origin','--expected-commit','--expected-platform-sha256','--result'];
  for(let index=2;index<process.argv.length;index++){
    const key=process.argv[index];
    assert.ok((required.includes(key)||key==='--apply')&&!options[key],'Invalid or duplicate maintenance option');
    options[key]=key==='--apply'?true:process.argv[++index];
    assert.ok(options[key],'Missing maintenance option value');
  }
  for(const key of required)assert.ok(options[key],'Missing '+key);
  const maintenance = new RuntimeMaintenance(options);
  try {
    await maintenance.run();
  } catch (error) {
    const recovery = maintenance.fromInstaller ? installerRestartRecovery(maintenance.report) : null;
    if (recovery) console.log('Upgrade recovery: ' + recovery);
    throw error;
  }
  if (maintenance.fromInstaller) console.log('Management URL: ' + maintenance.origin.href);
}
if(require.main===module || sea.isSea())main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={RuntimeMaintenance,inside,ordinary,inventory,copyTree,commandPath,execute,serviceStartTimeout,rendererBootstrap,snapshotDatabase,restoreDatabase,endpointPolicyVersion,verifyReleasePayload,installedOrigin,compareInstallerVersions,installerRestartRecovery};
