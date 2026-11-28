'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');

async function lockWindowsMaintenance(name = 'Global\\StreamKit.RuntimeMaintenance') {
  assert.equal(process.platform, 'win32');
  assert.match(name, /^Global\\StreamKit\.RuntimeMaintenance(?:\.[a-f0-9]{16})?$/);
  // The PowerShell thread that acquires the mutex owns it until the operator
  // process closes stdin. The kernel releases it even if that process exits.
  const command = `
    $ErrorActionPreference = 'Stop'
    $mutex = [Threading.Mutex]::new($false, '${name}')
    $owned = $false
    try {
      try { $owned = $mutex.WaitOne(0) }
      catch [Threading.AbandonedMutexException] {
        $owned = $true
        [Console]::WriteLine('abandoned')
        exit 1
      }
      if (-not $owned) { [Console]::WriteLine('busy'); exit 1 }
      [Console]::WriteLine('owned')
      [void][Console]::In.ReadToEnd()
    } finally {
      if ($owned) { $mutex.ReleaseMutex() }
      $mutex.Dispose()
    }
  `;
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const helper = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    {windowsHide:true, stdio:['pipe','pipe','ignore']});
  helper.stdin.on('error', () => {});
  const closed = new Promise(resolve => helper.once('close', resolve));
  const output = createInterface({input:helper.stdout});
  let outcome, timer;
  try {
    outcome = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Windows maintenance lock did not respond')), 10000);
      output.once('line', resolve);
      helper.once('error', () => reject(Error('Unable to start Windows maintenance lock')));
      helper.once('close', () => reject(Error('Windows maintenance lock exited before acquisition')));
    });
  } catch (error) {
    helper.stdin.end();
    helper.kill();
    await closed;
    throw error;
  } finally {
    clearTimeout(timer);
    output.close();
  }
  if (outcome !== 'owned') {
    helper.stdin.end();
    await closed;
    if (outcome === 'busy') throw Error('Another Windows runtime maintenance operation is active');
    if (outcome === 'abandoned') throw Error('A previous Windows maintenance was interrupted; inspect its report before retrying');
    throw Error('Unable to acquire Windows maintenance lock');
  }
  return async () => {
    helper.stdin.end();
    assert.equal(await closed, 0, 'Windows maintenance lock did not close normally');
  };
}

module.exports = {lockWindowsMaintenance};
