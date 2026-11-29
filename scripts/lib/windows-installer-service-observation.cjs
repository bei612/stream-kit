'use strict';

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');

const SERVICE_NAME = 'StreamKitOrchestrator';
const ERROR_SERVICE_DOES_NOT_EXIST = 1060;

function queryService(command, name = SERVICE_NAME) {
  assert.equal(process.platform, 'win32');
  assert.ok(command === 'qc' || command === 'query');
  assert.match(name, /^[A-Za-z0-9_-]+$/);
  const tool = path.join(process.env.SystemRoot, 'System32', 'sc.exe');
  const result = spawnSync(tool, [command, name], {
    encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 32768,
  });
  if (result.error) throw result.error;
  if (result.status === ERROR_SERVICE_DOES_NOT_EXIST) return null;
  assert.equal(result.status, 0, `SCM service observation failed (${command})`);
  return result.stdout;
}

function verifyServiceConfiguration(configuration, expectedCommand) {
  const field = label => {
    const matches = [...configuration.matchAll(new RegExp(`^[\\t ]*${label}[\\t ]*:[\\t ]*([^\\r\\n]+)`, 'gm'))];
    assert.equal(matches.length, 1, `SCM did not report exactly one ${label}`);
    return matches[0][1].trim();
  };
  assert.equal(field('SERVICE_NAME').toLowerCase(), SERVICE_NAME.toLowerCase());
  assert.equal(field('BINARY_PATH_NAME').toLowerCase(), expectedCommand.toLowerCase(),
    'Uninstaller does not own the registered SCM executable');
  assert.match(field('START_TYPE'), /^2(?:\s|$)/, 'Expected automatic SCM configuration before uninstall');
  assert.equal(field('SERVICE_START_NAME'), 'LocalSystem', 'Expected LocalSystem ownership before uninstall');
}

module.exports = {queryService, verifyServiceConfiguration};
