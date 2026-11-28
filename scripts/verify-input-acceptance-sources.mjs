import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const directory = 'artifacts/input-download'
const evidence = 'artifacts/android-input-evidence'
const file = name => path.join(directory, name)

export function productSource(run, jobs, repository, runID) {
  return linuxRuntimeSource(run, jobs, repository, runID, 'unified').commit
}

// Consumers must explicitly select a producer. Existing productSource callers
// remain restricted to the original unified-product workflow.
export function linuxRuntimeSource(run, jobs, repository, runID, producerProfile, {headBranch = 'main'} = {}) {
  let workflow, events, jobName
  if (producerProfile === 'unified') {
    workflow = '.github/workflows/windows-product-release.yml'
    events = ['workflow_dispatch']
    jobName = 'Linux product / Source-built Linux unified installer'
  } else if (producerProfile === 'standalone-linux') {
    workflow = '.github/workflows/linux-sunshine-build.yml'
    events = ['push', 'workflow_dispatch']
    jobName = 'Source-built Linux unified installer'
    assert.equal(run.status, 'completed')
    assert.equal(run.conclusion, 'success')
  } else throw Error('Unknown Linux runtime producer profile')
  assert.match(runID, /^[1-9][0-9]*$/)
  assert.equal(String(run.id), runID)
  assert.ok(run.status === 'in_progress' || (run.status === 'completed' && run.conclusion === 'success'))
  assert.equal(run.path, workflow)
  assert.equal(run.head_repository.full_name, repository)
  assert.equal(run.head_branch, headBranch)
  assert.ok(events.includes(run.event))
  assert.match(run.head_sha, /^[a-f0-9]{40}$/)
  const linux = jobs.jobs.filter(job => job.name === jobName)
  assert.equal(linux.length, 1)
  assert.equal(linux[0].status, 'completed')
  assert.equal(linux[0].conclusion, 'success')
  assert.equal(linux[0].head_sha, run.head_sha)
  assert.equal(linux[0].run_id, run.id)
  return { commit: run.head_sha, producerProfile, linuxJob: linux[0] }
}

function selectedProductSource(inputDirectory = directory) {
  const run = read(path.join(inputDirectory, 'product-run.json'))
  const jobs = read(path.join(inputDirectory, 'product-jobs.json'))
  return linuxRuntimeSource(run, jobs, process.env.GITHUB_REPOSITORY, process.env.PRODUCT_RUN_ID,
    process.env.RUNTIME_PRODUCER_PROFILE ?? 'unified')
}

function apkIdentity(provenance, signing, source) {
  assert.equal(provenance.schema_version, 1)
  assert.equal(provenance.application_id, 'io.github.bei612.streamkit')
  assert.equal(signing.application_id, provenance.application_id)
  assert.equal(provenance.source_commit, source.sha)
  assert.match(provenance.source_commit, /^[a-f0-9]{40}$/)
  assert.match(provenance.apk_sha256, /^[a-f0-9]{64}$/)
  assert.equal(provenance.signing_certificate_sha256, signing.certificate_sha256.replace(/[\s:]/g, '').toLowerCase())
}

export function androidCandidateSource(run, repository, runID) {
  assert.match(runID, /^[1-9][0-9]*$/)
  assert.equal(String(run.id), runID)
  assert.equal(run.status, 'completed')
  assert.equal(run.conclusion, 'success')
  assert.equal(run.path, '.github/workflows/android-release.yml')
  assert.equal(run.head_repository.full_name, repository)
  assert.equal(run.head_branch, 'main')
  assert.equal(run.event, 'workflow_dispatch')
  assert.match(run.head_sha, /^[a-f0-9]{40}$/)
  return run.head_sha
}

export function releaseIdentity(release, provenance, signing, source, tag) {
  assert.match(tag, /^v[0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[0-9]+|-android(?:-preview\.[0-9]+(?:\.[0-9]+)*)?)?$/)
  assert.equal(release.tag_name, tag)
  assert.equal(release.draft, false)
  assert.ok(release.published_at)
  apkIdentity(provenance, signing, source)
  const apk = release.assets.filter(asset => asset.name.endsWith('.apk'))
  assert.equal(apk.length, 1)
  assert.match(apk[0].name, /^stream-kit-[a-zA-Z0-9.-]+\.apk$/)
  return apk[0]
}

export function publishedAndroidMetadata(release) {
  const layouts = [
    { provenance: 'android-provenance.json', sbom: 'android-sbom.cdx.json' },
    { provenance: 'provenance.json', sbom: 'sbom.cdx.json' },
  ]
  const available = layouts.filter(layout =>
    Object.values(layout).some(name => release.assets.some(asset => asset.name === name)))
  assert.equal(available.length, 1, 'Expected one published Android metadata layout')
  const [layout] = available
  for (const name of Object.values(layout)) {
    assert.equal(release.assets.filter(asset => asset.name === name).length, 1, `Expected one ${name} release asset`)
  }
  return layout
}

function selectedAndroidProvenance() {
  if (process.env.ANDROID_RUN_ID) return read(file('provenance.json'))
  const release = read(file('android-release.json'))
  return JSON.parse(verifiedAsset(release, publishedAndroidMetadata(release).provenance))
}

function verifiedAsset(release, name, inputDirectory = directory) {
  const found = release.assets.filter(asset => asset.name === name)
  assert.equal(found.length, 1)
  const asset = found[0], bytes = fs.readFileSync(path.join(inputDirectory, name))
  assert.equal(asset.state, 'uploaded')
  assert.equal(bytes.length, asset.size)
  assert.equal(asset.digest, 'sha256:' + digest(bytes))
  return bytes
}

function verifyDownloads() {
  const { commit, producerProfile, linuxJob } = selectedProductSource()
  const manifest = read(file('installer-manifest.json'))
  assert.equal(manifest.commit, commit)
  assert.equal(manifest.platform, 'linux')
  assert.equal(manifest.architecture, 'amd64')
  assert.equal(manifest.distribution, 'ubuntu-24.04')
  assert.equal(manifest.payload_profile, 'runtime')
  assert.match(manifest.installer.file, /^stream-kit-[a-z0-9.-]+-ubuntu24\.04-amd64-setup\.run$/)
  assert.match(manifest.installer.sha256, /^[a-f0-9]{64}$/)
  assert.match(manifest.payload.sha256, /^[a-f0-9]{64}$/)
  const installer = fs.readFileSync(file(manifest.installer.file))
  assert.equal(installer.length, manifest.installer.bytes)
  assert.equal(digest(installer), manifest.installer.sha256)
  const marker = Buffer.from('\n__STREAM_KIT_PAYLOAD__\n'), offset = installer.indexOf(marker)
  assert.ok(offset > 0)
  const payload = installer.subarray(offset + marker.length)
  assert.equal(digest(payload), manifest.payload.sha256)
  fs.writeFileSync(file('runtime.deb'), payload)
  assert.ok(Boolean(process.env.ANDROID_RUN_ID) !== Boolean(process.env.ANDROID_RELEASE_TAG), 'Select exactly one APK producer')
  let provenance, apkFile, sbom, release = null, androidRun = null
  if (process.env.ANDROID_RUN_ID) {
    androidRun = read(file('android-run.json'))
    const source = androidCandidateSource(androidRun, process.env.GITHUB_REPOSITORY, process.env.ANDROID_RUN_ID)
    assert.equal(source, commit, 'Candidate APK and server must have the same source')
    provenance = read(file('provenance.json'))
    apkIdentity(provenance, read('third_party-manifests/android-signing.json'), {sha:source})
    const apks = fs.readdirSync(directory).filter(name => name.endsWith('.apk'))
    assert.equal(apks.length, 1)
    apkFile = apks[0]
    assert.match(apkFile, /^stream-kit-[a-zA-Z0-9.-]+\.apk$/)
    assert.equal(digest(fs.readFileSync(file(apkFile))), provenance.apk_sha256)
    sbom = read(file('sbom.cdx.json'))
  } else {
    release = read(file('android-release.json'))
    const metadata = publishedAndroidMetadata(release)
    provenance = JSON.parse(verifiedAsset(release, metadata.provenance))
    apkFile = releaseIdentity(release, provenance, read('third_party-manifests/android-signing.json'), read(file('android-source.json')), process.env.ANDROID_RELEASE_TAG).name
    assert.equal(digest(verifiedAsset(release, apkFile)), provenance.apk_sha256)
    sbom = JSON.parse(verifiedAsset(release, metadata.sbom))
  }
  assert.equal(sbom.bomFormat, 'CycloneDX')
  assert.ok(sbom.metadata.component.hashes.some(h => h.alg === 'SHA-256' && h.content === provenance.apk_sha256))
  assert.ok(sbom.metadata.properties.some(p => p.name === 'stream-kit:source-commit' && p.value === provenance.source_commit))
  fs.mkdirSync(evidence, { recursive: true })
  fs.writeFileSync(path.join(evidence, 'provenance.json'), JSON.stringify({
    runtime_commit: commit, installer_sha256: manifest.installer.sha256, payload_sha256: manifest.payload.sha256,
    product_run_id: linuxJob.run_id, product_linux_job_id: linuxJob.id, runtime_producer_profile: producerProfile,
    android_release_tag: release?.tag_name ?? null, android_release_id: release?.id ?? null,
    android_run_id: androidRun?.id ?? null, apk_file: apkFile,
    apk_source_commit: provenance.source_commit, apk_sha256: provenance.apk_sha256,
    apk_signer_sha256: provenance.signing_certificate_sha256, apk_signature_verified: false,
    acceptance_commit: process.env.GITHUB_SHA, runtime_rebuilt: false, apk_rebuilt: false,
  }, null, 2) + '\n')
}

export function verifyApkSigner(signature, expected) {
  const signers = [...signature.matchAll(/(?:Signer #\d+|V[0-9.]+ Signer):? certificate SHA-256 digest: ([0-9a-f]+)/gi)].map(m => m[1].toLowerCase())
  assert.deepEqual([...new Set(signers)], [expected])
  assert.match(signature, /Number of signers: 1/)
  assert.match(signature, /Verified using v2 scheme \(APK Signature Scheme v2\): true/)
}

function verifyApkBytes(apk, provenance) {
  const tools = path.join(process.env.ANDROID_HOME, 'build-tools/36.0.0')
  assert.equal(digest(fs.readFileSync(apk)), provenance.apk_sha256)
  const signature = execFileSync(path.join(tools, 'apksigner'), ['verify', '--verbose', '--print-certs', apk], { encoding: 'utf8' })
  verifyApkSigner(signature, provenance.signing_certificate_sha256)
  const badging = execFileSync(path.join(tools, 'aapt2'), ['dump', 'badging', apk], { encoding: 'utf8' })
  assert.ok(badging.includes(`package: name='${provenance.application_id}' versionCode='${provenance.version_code}' versionName='${provenance.version}'`))
  assert.ok(!badging.includes('application-debuggable'))
  const embedded = JSON.parse(execFileSync('python3', ['-c', 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.read("assets/stream-kit-build.json").decode())', apk], { encoding: 'utf8' }))
  assert.deepEqual(embedded, { version: provenance.version, version_code: provenance.version_code, source_commit: provenance.source_commit, source_dirty: false })
}

function verifyAPK() {
  const report = read(path.join(evidence, 'provenance.json'))
  const provenance = selectedAndroidProvenance()
  assert.equal(provenance.apk_sha256, report.apk_sha256)
  assert.equal(provenance.source_commit, report.apk_source_commit)
  assert.equal(provenance.signing_certificate_sha256, report.apk_signer_sha256)
  verifyApkBytes(file(report.apk_file), provenance)
  report.apk_signature_verified = true
  fs.writeFileSync(path.join(evidence, 'provenance.json'), JSON.stringify(report, null, 2) + '\n')
}

function verifyUpgradeBaseline() {
  const baseline = 'artifacts/input-android-baseline'
  const release = read(path.join(baseline, 'release.json'))
  const target = selectedAndroidProvenance()
  const provenance = JSON.parse(verifiedAsset(release, 'android-provenance.json', baseline))
  const tag = process.env.ANDROID_BASELINE_TAG
  assert.equal(release.prerelease, false)
  assert.equal(tag, `v${provenance.version}`)
  assert.ok(Number.isSafeInteger(provenance.version_code) && provenance.version_code < target.version_code)
  const apkName = releaseIdentity(release, provenance, read('third_party-manifests/android-signing.json'), read(path.join(baseline, 'source.json')), tag).name
  const apk = path.join(baseline, apkName)
  verifiedAsset(release, apkName, baseline)
  verifyApkBytes(apk, provenance)
  fs.writeFileSync(path.join(evidence, 'upgrade-baseline.json'), JSON.stringify({tag, apk, source_commit:provenance.source_commit, apk_sha256:provenance.apk_sha256, version_code:provenance.version_code}, null, 2) + '\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2]
  if (mode === 'product-run') console.log(selectedProductSource(process.argv[3]).commit)
  else if (mode === 'android-run') console.log(androidCandidateSource(read(file('android-run.json')), process.env.GITHUB_REPOSITORY, process.env.ANDROID_RUN_ID))
  else if (mode === 'release-assets') console.log(Object.values(publishedAndroidMetadata(read(file('android-release.json')))).join('\n'))
  else if (mode === 'downloads') verifyDownloads()
  else if (mode === 'apk') verifyAPK()
  else if (mode === 'baseline') verifyUpgradeBaseline()
  else throw Error('Expected product-run, android-run, release-assets, downloads, apk or baseline')
}
