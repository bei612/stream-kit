'use strict';

// Exercises the operator tool on a disposable installed Windows service.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {once} = require('node:events');
const {RuntimeMaintenance, execute, serviceStartTimeout, endpointPolicyVersion} = require('../maintain-windows-runtime.cjs');

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function configureTLS(program, data, origin, openssl, prepareTrust) {
  const control = path.join(program, 'orchestrator', 'orchestrator.exe');
  const config = path.join(data, 'orchestrator.json');
  const gateway = path.join(data, 'gateway', 'config.json');
  const settings = read(config), media = read(gateway);
  const gatewayURL = new URL(settings.moonlight_web.base_url);
  assert.equal(gatewayURL.hostname, '127.0.0.1');
  assert.equal(settings.server.bind_address, `${origin.hostname}:${origin.port}`);
  execute(control, ['service', 'stop', '--config', config]);

  const caCert = path.join(data, 'rollback-fixture-ca.crt');
  const caKey = path.join(data, 'rollback-fixture-ca.key');
  const leafCert = path.join(data, 'gateway', 'rollback-fixture-server.crt');
  const leafKey = path.join(data, 'gateway', 'rollback-fixture-server.key');
  execute(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '35',
    '-subj', '/CN=Stream Kit hosted rollback fixture', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', caKey, '-out', caCert]);
  settings.server.tls_cert = leafCert;
  settings.server.tls_key = leafKey;
  settings.server.lan_tls = {ca_cert: caCert, ca_key: caKey, hosts: ['localhost', '127.0.0.1']};
  gatewayURL.protocol = 'https:';
  settings.moonlight_web.base_url = gatewayURL.origin;
  settings.components.web_server.health_check.url = new URL('/stream.html', gatewayURL).href;
  media.web_server.control_plane_url = origin.origin;
  media.web_server.certificate = {certificate_pem: leafCert, private_key_pem: leafKey};
  media.web_server.session_cookie_secure = true;
  fs.writeFileSync(config, JSON.stringify(settings));
  fs.writeFileSync(gateway, JSON.stringify(media));
  prepareTrust(caCert);
  // The baseline service issues the leaf and the maintenance client uses the configured CA.
  execute(control, ['service', 'start', '--config', config], undefined, serviceStartTimeout);
  return [caCert, caKey, leafKey];
}

function addFixtureMachineRoot(file) {
  const ca = new crypto.X509Certificate(fs.readFileSync(file));
  assert.ok(ca.ca && ca.checkIssued(ca) && ca.verify(ca.publicKey));
  const thumbprint = ca.fingerprint.replaceAll(':', '');
  assert.match(thumbprint, /^[A-F0-9]{40}$/);
  const storePath = `Cert:\\LocalMachine\\Root\\${thumbprint}`;
  const powershell = script => {
    const command = Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, 'utf16le').toString('base64');
    execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command]);
  };
  powershell(`if (Test-Path -LiteralPath '${storePath}') { throw 'Fixture root already exists' }`);
  const remove = () => powershell(`
    if (Test-Path -LiteralPath '${storePath}') { Remove-Item -LiteralPath '${storePath}' }
    if (Test-Path -LiteralPath '${storePath}') { throw 'Fixture root was not removed' }
  `);
  try {
    powershell(`
      $root = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
      try {
        $ca = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String('${ca.raw.toString('base64')}'))
        $root.Open('ReadWrite,OpenExistingOnly')
        $root.Add($ca)
      } finally { $root.Dispose() }
      if (-not (Test-Path -LiteralPath '${storePath}')) { throw 'Fixture root was not installed' }
    `);
  } catch (error) {
    remove();
    throw error;
  }
  return remove;
}

class PortConflictMaintenance extends RuntimeMaintenance {
  async startService() {
    if (this.report.step !== 'starting_service') return super.startService();
    const result = path.join(path.dirname(this.resultFile), 'maintenance-concurrent-result.json');
    const concurrent = new RuntimeMaintenance({...this.options, '--result': result});
    await assert.rejects(concurrent.run(), /Runtime maintenance failed/);
    const rejected = read(result);
    assert.equal(rejected.failed_step, 'acquiring_lock');
    assert.equal(rejected.error, 'Another Windows runtime maintenance operation is active');
    assert.equal(rejected.success, false);
    this.concurrentOperationRejected = true;
    const listener = net.createServer(socket => socket.destroy());
    try {
      const bound = once(listener, 'listening');
      listener.listen({host: this.origin.hostname, port: Number(this.origin.port), exclusive: true});
      await bound;
      this.portReserved = true;
      await super.startService();
    } finally {
      if (listener.listening) await new Promise(resolve => listener.close(resolve));
    }
  }
}

async function verifyWindowsMaintenance(options) {
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  const needsMachineTrust = process.env.BASELINE_MACHINE_CA_TRUST === 'true';
  let removeFixtureRoot;
  let evidence;
  try {
    evidence = await exerciseMaintenance(options, caCert => {
      if (needsMachineTrust) removeFixtureRoot = addFixtureMachineRoot(caCert);
    });
  } finally {
    if (removeFixtureRoot) removeFixtureRoot();
  }
  return {...evidence, legacy_machine_ca_fixture_used_and_removed: needsMachineTrust};
}

async function exerciseMaintenance({program, data, output, candidate, candidateCommit, candidateManifestDigest, openssl, example, control, request, baselineCommit, verifyApply}, prepareTrust) {
  assert.match(candidateCommit, /^[a-f0-9]{40}$/);
  assert.match(candidateManifestDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(candidateCommit, baselineCommit, 'Select two distinct immutable runtime builds');

  const origin = new URL(control);
  assert.equal(origin.hostname, '127.0.0.1');
  origin.protocol = 'https:';
  const registration = await request('/apps/local', 'POST', {
    name: 'Windows maintenance Example', exe_path: example, working_dir: path.dirname(example), capture_mode: 'desktop',
  });
  assert.match(registration.id, /^[a-zA-Z0-9-]+$/);
  const watchPath = `/apps/${registration.id}/watch-link`;
  const before = await request(watchPath, 'POST');
  assert.ok(before.enabled && /^\/watch#key=[A-Za-z0-9_-]+$/.test(before.path), 'Baseline viewing link unavailable');

  const trustFiles = configureTLS(program, data, origin, openssl, prepareTrust);
  const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const trustBefore = trustFiles.map(digest);
  const result = path.join(output, 'maintenance-result.json');
  const options = {
    '--platform': candidate, '--program-dir': program, '--data-dir': data, '--origin': origin.href,
    '--expected-commit': candidateCommit, '--expected-platform-sha256': candidateManifestDigest,
    '--result': result, '--apply': true,
  };
  const rejectionResult = path.join(output, 'maintenance-untrusted-result.json');
  const wrongDigest = digest(path.join(program, 'platform-manifest.json'));
  const untrusted = new RuntimeMaintenance({...options, '--expected-platform-sha256': wrongDigest, '--result': rejectionResult});
  const existingService = untrusted.service();
  await assert.rejects(untrusted.run(), /Runtime maintenance failed/);
  const rejected = read(rejectionResult);
  assert.equal(rejected.failed_step, 'authenticating_payload');
  assert.match(rejected.error, /does not match the trusted installer release digest/);
  assert.equal(rejected.staged_payload_verified, undefined);
  assert.deepEqual(untrusted.service(), existingService, 'Untrusted payload modified the running service');

  const preflightResult = path.join(output, 'maintenance-preflight-result.json');
  const preflight = new RuntimeMaintenance({...options, '--apply': false, '--result': preflightResult});
  await preflight.run();
  const preflightRecord = read(preflightResult);
  assert.equal(preflightRecord.step, 'preflight_complete');
  assert.equal(preflightRecord.source_payload_verified, true);
  assert.equal(preflightRecord.staged_payload_verified, undefined);
  assert.deepEqual(preflight.service(), existingService, 'Preflight modified the running service');

  const maintenance = new PortConflictMaintenance(options);
  await assert.rejects(maintenance.run(), /Runtime maintenance failed/);
  const record = read(result);
  assert.equal(maintenance.concurrentOperationRejected, true);
  assert.equal(maintenance.portReserved, true, 'Candidate control socket was not reserved by the fixture');
  assert.equal(record.failed_step, 'starting_service');
  assert.equal(record.command_failure?.executable, 'orchestrator.exe');
  assert.ok(Number.isInteger(record.command_failure?.exit_code) && record.command_failure.exit_code !== 0,
    'The native candidate service start must return a real failure');
  assert.equal(record.success, false);
  assert.equal(record.expected_platform_sha256, candidateManifestDigest);
  assert.equal(record.staged_payload_verified, true);
  assert.equal(record.staged_configuration_verified, true);
  if (record.rollback_restart_required) {
    assert.equal(record.rollback_files_restored, true);
    assert.equal(record.rollback_failed_step, 'restoring_legacy_audio_policy');
    assert.equal(record.rollback_command_failure?.exit_code, 3010);
    assert.equal(record.original_service_start_mode, 'Auto');
    assert.fail('Legacy audio rollback requires a Windows restart; the hosted run has no post-restart readiness evidence');
  }
  assert.equal(record.rollback, true);
  assert.equal(record.rollback_files_restored, true);
  assert.equal(record.previous_source, baselineCommit);
  assert.equal(record.source, candidateCommit);
  const endpointPolicyChanged = endpointPolicyVersion(program) !== endpointPolicyVersion(candidate);
  if (endpointPolicyChanged) {
    assert.equal(record.audio_policy_migrated, true, 'Candidate endpoint policy was not applied before service startup');
    assert.equal(record.audio_policy_rolled_back, true, 'Baseline endpoint policy was not restored');
  }
  const health = await maintenance.api('/health');
  assert.equal(health.commit, baselineCommit);
  assert.ok(['sunshine', 'web_server'].every(name => health.components[name]?.status === 'running'));
  const after = await maintenance.api(watchPath);
  assert.ok(after.enabled && after.path === before.path, 'The original viewing link did not survive rollback');
  assert.deepEqual(trustFiles.map(digest), trustBefore, 'Deployment trust changed during rollback');
  const evidence = {passed: true, baseline_commit: baselineCommit, candidate_commit: candidateCommit,
    real_listener_conflict: true, original_runtime_ready: true, original_watch_link_preserved: true,
    ca_and_private_keys_preserved: true, concurrent_maintenance_rejected_before_validation: true,
    expected_platform_sha256: candidateManifestDigest, wrong_release_digest_rejected: true,
    source_verified_without_service_restart: true, staged_payload_and_configuration_verified: true,
    rollback_files_restored: true,
    endpoint_policy_migrated_and_restored: endpointPolicyChanged};
  if (verifyApply) {
    const protectedFiles = [...trustFiles, path.join(data, 'orchestrator.json'), path.join(program, 'unins000.exe')];
    const previous = protectedFiles.map(digest);
    const applyResult = path.join(output, 'maintenance-apply-result.json');
    const upgrade = new RuntimeMaintenance({...options, '--result': applyResult});
    await upgrade.run();
    const applied = read(applyResult);
    assert.equal(applied.success, true);
    assert.equal(applied.step, 'complete');
    assert.equal(applied.previous_source, baselineCommit);
    assert.equal(applied.source, candidateCommit);
    assert.equal(applied.expected_platform_sha256, candidateManifestDigest);
    assert.equal(applied.staged_payload_verified, true);
    assert.equal(applied.staged_configuration_verified, true);
    const nextHealth = await upgrade.api('/health');
    assert.equal(nextHealth.commit, candidateCommit);
    assert.ok(['sunshine', 'web_server'].every(name => nextHealth.components[name]?.status === 'running'));
    assert.equal(read(path.join(program, 'platform-manifest.json')).commit, candidateCommit);
    const nextWatch = await upgrade.api(watchPath);
    assert.ok(nextWatch.enabled && nextWatch.path === before.path, 'Original viewing link changed during successful maintenance');
    assert.deepEqual(protectedFiles.map(digest), previous, 'Successful maintenance changed the deployment state or installed uninstaller');
    assert.equal(endpointPolicyVersion(program), endpointPolicyVersion(candidate));
    evidence.successful_apply = {
      passed: true,
      source_commit: candidateCommit,
      original_watch_link_preserved: true,
      original_config_and_trust_preserved: true,
      original_uninstaller_preserved: true,
      audio_endpoint_policy_verified: true,
    };
  }
  return evidence;
}

module.exports = {verifyWindowsMaintenance};
