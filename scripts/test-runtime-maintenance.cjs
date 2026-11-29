const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {createHash,randomBytes}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {lockWindowsMaintenance}=require('./lib/windows-maintenance-lock.cjs');
const {inside,ordinary,inventory,copyTree,commandPath,execute,serviceStartTimeout,rendererBootstrap,snapshotDatabase,restoreDatabase,endpointPolicyVersion,verifyReleasePayload,installerRestartRecovery}=require('./maintain-windows-runtime.cjs');

test('installer restart guidance is tied to the verified rollback outcome',()=>{
  const audioRestart={success:false,upgrade_audio_restart_required:true};
  assert.equal(installerRestartRecovery(audioRestart),null);
  assert.equal(installerRestartRecovery({...audioRestart,rollback_files_restored:true,rollback:false}),null);
  assert.equal(installerRestartRecovery({...audioRestart,rollback_files_restored:true,rollback:true}),'retry-after-restart');
  assert.equal(installerRestartRecovery({...audioRestart,rollback_files_restored:true,rollback:false,rollback_restart_required:true}),'restore-pending-restart');
  assert.equal(installerRestartRecovery({...audioRestart,success:true,rollback_files_restored:true,rollback:true}),null);
});

test('the Windows kernel lock rejects a second process and releases for the next operator', {skip:process.platform!=='win32'}, async()=>{
  const name='Global\\StreamKit.RuntimeMaintenance.'+randomBytes(8).toString('hex');
  const release=await lockWindowsMaintenance(name);
  try {
    await assert.rejects(lockWindowsMaintenance(name), /maintenance operation is active/);
  } finally {
    await release();
  }
  const next=await lockWindowsMaintenance(name);
  await next();
});

test('closing the operator process releases its Windows lock without a stale lock file', {skip:process.platform!=='win32'}, async t=>{
  const name='Global\\StreamKit.RuntimeMaintenance.'+randomBytes(8).toString('hex');
  const library=path.join(__dirname,'lib/windows-maintenance-lock.cjs');
  const processScript=`require(${JSON.stringify(library)}).lockWindowsMaintenance(${JSON.stringify(name)}).then(()=>console.log('locked'));`;
  const operator=spawn(process.execPath,['-e',processScript],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  const closed=once(operator,'close');
  t.after(async()=>{if(operator.exitCode===null&&operator.signalCode===null)operator.kill();await closed;});
  const line=await Promise.race([once(operator.stdout,'data'),closed.then(()=>[]),delay(10000,[],{ref:false})]);
  assert.equal(String(line[0]).trim(),'locked');
  await assert.rejects(lockWindowsMaintenance(name),/maintenance operation is active/);
  operator.kill();
  await closed;
  const next=await lockWindowsMaintenance(name);
  await next();
});

test('maintenance watchdog preserves native startup deadlines and bounded failure metadata',()=>{
  assert.ok(serviceStartTimeout>60000+90000);
  assert.throws(()=>execute(process.execPath,['-e',"process.stderr.write('private-value');process.exit(7)"]),error=>{
    assert.equal(error.commandFailure.exit_code,7);
    assert.ok(!JSON.stringify(error).includes('private-value'));
    assert.ok(!error.message.includes('private-value'));
    return true;
  });
  assert.throws(()=>execute(process.execPath,['-e','setInterval(()=>{},1000)'],undefined,200),error=>{
    assert.equal(error.commandFailure.code,'ETIMEDOUT');
    assert.equal(error.commandFailure.timeout_ms,200);
    assert.ok(error.commandFailure.elapsed_ms<10000);
    return true;
  });
  const child=require('node:child_process').spawnSync(process.execPath,['-e',
    "const {execute}=require('./scripts/maintain-windows-runtime.cjs');try{execute(process.execPath,['-e',\"process.stderr.write('private-value');process.exit(7)\"])}catch{process.exitCode=3}"],
    {cwd:path.join(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(child.status,3);
  assert.equal(child.stdout,'');assert.equal(child.stderr,'');
});

test('maintenance confines paths and verifies real copied bytes without following junctions',t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'stream-kit-maintenance-'));
  const temp=fs.realpathSync(os.tmpdir());
  t.after(()=>{assert.ok(path.resolve(base).startsWith(temp+path.sep));fs.rmSync(base,{recursive:true});});
  const source=path.join(base,'source'),outside=path.join(base,'other');
  fs.mkdirSync(source);fs.mkdirSync(outside);fs.mkdirSync(path.join(source,'nested'));
  fs.mkdirSync(path.join(source,'sunshine'));
  rendererBootstrap(source);assert.ok(!fs.existsSync(path.join(source,'sunshine','config')));
  rendererBootstrap(source,true);rendererBootstrap(source,true);
  assert.deepEqual(fs.readdirSync(path.join(source,'sunshine','config')),[]);
  fs.writeFileSync(path.join(source,'sunshine','config','state'),'private');
  assert.throws(()=>rendererBootstrap(source,true),/local state/);
  fs.unlinkSync(path.join(source,'sunshine','config','state'));
  fs.writeFileSync(path.join(source,'nested','state.bin'),Buffer.alloc(100000,31));
  assert.equal(commandPath(path.join(base,'file.json')),path.join(base,'file.json'));
  assert.equal(commandPath(path.join(base,'with space.json')),'"'+path.join(base,'with space.json')+'"');
  assert.throws(()=>commandPath(path.join(base,'bad"file.json')));
  assert.equal(inside(base,path.join(source,'nested')),path.join(source,'nested'));
  assert.throws(()=>inside(base,base));
  assert.throws(()=>inside(base,path.join(base,'..','escaped')));
  assert.throws(()=>inventory(source,99999));
  const target=path.join(base,'copy');copyTree(source,target,100000);
  assert.deepEqual(inventory(source,100000),inventory(target,100000));
  assert.throws(()=>copyTree(source,target,100000));
  fs.writeFileSync(path.join(target,'nested','state.bin'),Buffer.alloc(100000,32));
  assert.notDeepEqual(inventory(source,100000),inventory(target,100000));
  fs.symlinkSync(outside,path.join(source,'linked'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>ordinary(path.join(source,'linked')));
  assert.throws(()=>inventory(source,100000));
});

test('maintenance binds the platform inventory to an independently selected release digest',t=>{
  const temp=fs.realpathSync(os.tmpdir());
  const directory=fs.mkdtempSync(path.join(temp,'stream-kit-platform-authentication-'));
  t.after(()=>{inside(temp,ordinary(directory));fs.rmSync(directory,{recursive:true});});
  const commit='f'.repeat(40);
  const components=['orchestrator','media-gateway','sunshine'].map(component=>({
    component,commit,manifest_path:`${component}/bundle-manifest.json`,
  }));
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const write=(relative,contents)=>{
    fs.writeFileSync(path.join(directory,relative),contents);
    return {path:relative,bytes:Buffer.byteLength(contents),sha256:digest(contents)};
  };
  const files=[write('README.md','Release instructions')];
  for(const component of components){
    fs.mkdirSync(path.join(directory,component.component));
    files.push(write(component.manifest_path,JSON.stringify({commit})));
  }
  const manifest=JSON.stringify({schema_version:1,commit,platform:'windows',architecture:'amd64',components,files});
  const releaseDigest=write('platform-manifest.json',manifest).sha256;
  verifyReleasePayload(directory,commit,releaseDigest);

  assert.throws(()=>verifyReleasePayload(directory,commit,'0'.repeat(64)),/trusted installer release digest/);
  write('platform-manifest.json',manifest+'\n');
  assert.throws(()=>verifyReleasePayload(directory,commit,releaseDigest),/trusted installer release digest/);
  write('platform-manifest.json',manifest);

  write('README.md','Different instructions');
  assert.throws(()=>verifyReleasePayload(directory,commit,releaseDigest),/file does not match: README.md/);
  write('README.md','Release instructions');
  write('orchestrator/extra.txt','Unexpected file inside a component');
  assert.throws(()=>verifyReleasePayload(directory,commit,releaseDigest),/unlisted files/);
});

test('legacy and current Windows bundles declare distinct endpoint policies',t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'stream-kit-maintenance-policy-'));
  t.after(()=>fs.rmSync(base,{recursive:true}));
  const component=path.join(base,'orchestrator');
  fs.mkdirSync(component);
  const manifest=path.join(component,'bundle-manifest.json');
  fs.writeFileSync(manifest,'{}');
  assert.equal(endpointPolicyVersion(base),1);
  fs.writeFileSync(manifest,'{"windows_endpoint_policy_version":2}');
  assert.equal(endpointPolicyVersion(base),2);
  fs.writeFileSync(manifest,'{"windows_endpoint_policy_version":3}');
  assert.throws(()=>endpointPolicyVersion(base),/Unsupported Windows endpoint policy version/);
});

test('rollback restores the cold SQLite database and rejects a changed snapshot before moving data',t=>{
  const temp=fs.realpathSync(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'stream-kit-rollback-'));
  t.after(()=>{inside(temp,ordinary(root));fs.rmSync(root,{recursive:true});});
  const database=path.join(root,'state.db');
  const saved=path.join(root,'saved');
  fs.mkdirSync(saved);
  const changed=path.join(root,'changed');
  fs.mkdirSync(changed);
  const configure=(file,id)=>{
    const db=new DatabaseSync(file);
    try {
      db.exec('PRAGMA journal_mode=WAL; CREATE TABLE apps (id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO apps VALUES (?)').run(id);
    } finally { db.close(); }
  };
  const readID=file=>{
    const db=new DatabaseSync(file,{readOnly:true});
    try { return db.prepare('SELECT id FROM apps').get().id; }
    finally { db.close(); }
  };
  configure(database,'existing-app');
  const original=snapshotDatabase(database,saved);
  const damaged=snapshotDatabase(database,changed);
  fs.appendFileSync(path.join(changed,'database'),'altered');

  fs.unlinkSync(database);
  configure(database,'candidate-app');
  const move=(source,target)=>fs.renameSync(inside(root,source),inside(root,target));
  assert.throws(()=>restoreDatabase(database,changed,damaged,move),/snapshot changed/);
  assert.equal(readID(database),'candidate-app');
  assert.ok(!fs.existsSync(path.join(changed,'failed-database')));

  restoreDatabase(database,saved,original,move);
  assert.equal(readID(database),'existing-app');
  assert.equal(readID(path.join(saved,'failed-database')),'candidate-app');
});
