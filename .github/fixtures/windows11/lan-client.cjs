'use strict';

// The browser and HTTPS probes run outside the Windows guest, on its TAP LAN.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const {isIPv4} = require('node:net');
const {once} = require('node:events');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {setTimeout: delay} = require('node:timers/promises');
const {promisify} = require('node:util');
const run = promisify(execFile);

assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.platform, 'linux');
const [folder, output, tap] = process.argv.slice(2);
assert.equal(tap, 'sk-win11-lan', 'Client address changes require the owned Windows test TAP');
const network = JSON.parse(fs.readFileSync(path.join(folder, 'network.json')));
assert.ok([network.client_address, network.new_client_address, network.old_address, network.new_address].every(isIPv4));
const ca = fs.readFileSync(path.join(folder, 'ca.crt'));
const report = {passed:false, network};
const save = () => fs.writeFileSync(path.join(output, 'windows-lan-client.json'), JSON.stringify(report, null, 2) + '\n');
const listeners = new Set();
const closeListeners = () => { for (const listener of listeners) listener.close(); };

async function clientAddresses() {
  const {stdout} = await run('ip', ['-j', '-4', 'address', 'show', 'dev', tap], {timeout:2500});
  const [link] = JSON.parse(stdout);
  assert.equal(link?.ifname, tap);
  return link.addr_info.filter(address => address.family === 'inet').map(address => address.local).sort();
}

function tls(address, port, resource, obsolete, clientAddress) {
  return new Promise((resolve, reject) => {
    const req = https.get({hostname:address, port, path:resource, ca, localAddress:clientAddress, agent:false}, res => {
      const peer = res.socket.getPeerCertificate();
      res.resume();
      try {
        assert.equal(res.statusCode, 200);
        assert.equal(res.socket.remoteAddress, address);
        assert.equal(res.socket.localAddress, clientAddress);
        const cert = new crypto.X509Certificate(peer.raw);
        assert.equal(cert.checkIP(address), address);
        assert.equal(cert.checkIP(obsolete), undefined);
        resolve({address, client_address:clientAddress, port, leaf_fingerprint:cert.fingerprint256, obsolete_ip_absent:true});
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.setTimeout(2500, () => req.destroy(Error('TLS probe timed out')));
  });
}

const browser = spawn(process.execPath, ['tools/network-acceptance/browser.cjs'], {stdio:['pipe','pipe','ignore']});
const events = createInterface({input:browser.stdout})[Symbol.asyncIterator]();
browser.on('error', () => {});
browser.stdin.on('error', () => {});
process.once('SIGTERM', () => {
  browser.stdin.end();
  browser.kill('SIGTERM');
  for (const listener of listeners) listener.closeAllConnections();
  closeListeners();
});
let sequence = 0;
async function ask(message) {
  const id = ++sequence;
  browser.stdin.write(JSON.stringify({...message,id}) + '\n');
  const line = await events.next();
  assert.equal(line.done, false, 'Independent browser exited');
  const response = JSON.parse(line.value);
  assert.equal(response.id, id);
  if (response.error) {
    report.browser_failure = response.state;
    report.browser_reachability = response.reachability;
    report.browser_transport_events = response.transport_events;
    report.browser_new_page_same_link = response.reopened;
    throw Error(response.error);
  }
  return response.result;
}

let hostname, state = 'before';
async function resolveMdns() {
  const {stdout} = await run('avahi-resolve-host-name', ['-4',hostname], {encoding:'utf8',timeout:4000,maxBuffer:4096});
  const fields = stdout.trim().split('\t');
  assert.equal(fields.length, 2, 'Unexpected mDNS response format');
  const [name, address] = fields;
  // DNS names are case-insensitive. Avahi prints the name from the responder.
  assert.match(name, /^[a-z0-9.-]+$/i, 'Invalid name in mDNS response');
  assert.ok(isIPv4(address), 'mDNS response did not contain an IPv4 address');
  return {name, address};
}

async function observe(address, obsolete, clientAddress) {
  const start = Date.now();
  while (Date.now()-start < 80000) {
    const [dns, ...httpsChecks] = await Promise.allSettled([
      resolveMdns(),
      tls(address, 19000, '/api/v1/health', obsolete, clientAddress),
      tls(address, 18080, '/config.js', obsolete, clientAddress),
    ]);
    const mdns = dns.status === 'fulfilled' ? dns.value : null;
    const listeners = httpsChecks.map(result => result.status === 'fulfilled' ? result.value : null);
    const addressMatches = mdns !== null && mdns.name.replace(/\.$/, '').toLowerCase() === hostname && mdns.address === address;
    const sharedLeaf = listeners[0] !== null && listeners[1] !== null && listeners[0].leaf_fingerprint === listeners[1].leaf_fingerprint;
    report.last_readiness_observation = {expected_hostname:hostname, expected_address:address, mdns, listeners,
      errors:[dns,...httpsChecks].map(result => result.status === 'rejected' ? result.reason.message.split('\n',1)[0] : null),
      address_matches:addressMatches, shared_leaf:sharedLeaf};
    if (addressMatches && sharedLeaf) {
      return {resolved:mdns.name+'\t'+mdns.address, listeners, observed_after_ms:Date.now()-start};
    }
    await delay(400);
  }
  throw Error('Independent client readiness did not verify both the expected mDNS address and shared HTTPS identity');
}
function verifyMedia(media, ipv4) {
  assert.equal(media.remote_address, ipv4);
  assert.deepEqual(media.remote_host_addresses, [ipv4]);
  assert.ok(media.remote_port >= 51000 && media.remote_port <= 51100);
  assert.ok(media.frames >= 30 && media.audio_packets > 0);
}

let busy = false;
async function handle(req, res) {
  const expectedPeer = state === 'before' ? network.old_address : network.new_address;
  const client = state === 'before' ? network.client_address : network.new_client_address;
  if (busy || req.method !== 'POST' || req.url !== '/'+state || req.socket.remoteAddress !== expectedPeer || req.socket.localAddress !== client) {
    req.resume(); res.writeHead(409).end(); return;
  }
  busy = true;
  report.stage = state;
  try {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      assert.ok(text.length <= 2048, 'Oversized guest fixture message');
    }
    if (state === 'before') {
      const message = JSON.parse(text);
      assert.match(message.hostname, /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/);
      assert.ok(typeof message.watch === 'string' && /^\/watch#key=[A-Za-z0-9_-]+$/.test(message.watch),
        'Guest did not provide a permanent viewing path');
      hostname = message.hostname;
      report.client_addresses_before = await clientAddresses();
      assert.deepEqual(report.client_addresses_before, [network.client_address]);
      report.before = await observe(network.old_address, network.new_address, client);
      save();
      report.before.media = await ask({action:'start', hostname,
        url:new URL(message.watch,`https://${hostname}:19000`).href, address:network.old_address});
      verifyMedia(report.before.media, network.old_address);
      // Keep the first address only long enough to acknowledge this request.
      // The second request must arrive on the new pair before old routes are removed.
      await run('sudo', ['-n', 'ip', 'address', 'add', `${network.new_client_address}/24`, 'dev', tap], {timeout:5000});
      await listen(network.new_client_address);
      state = 'after';
    } else {
      await run('sudo', ['-n', 'ip', 'address', 'del', `${network.client_address}/24`, 'dev', tap], {timeout:5000});
      report.client_addresses_after = await clientAddresses();
      assert.deepEqual(report.client_addresses_after, [network.new_client_address]);
      report.after = await observe(network.new_address, network.old_address, client);
      assert.notEqual(report.after.listeners[0].leaf_fingerprint, report.before.listeners[0].leaf_fingerprint);
      save();
      report.after.media = await ask({action:'recover', address:network.new_address});
      verifyMedia(report.after.media, network.new_address);
      await ask({action:'close'});
      report.same_page_recovered = true;
      report.passed = true;
      state = 'done';
      browser.stdin.end();
    }
    save();
    res.writeHead(204).end();
    if (state === 'done') closeListeners();
  } catch (error) {
    report.error = error.message.split('\n', 1)[0];
    save();
    res.writeHead(500).end();
    browser.stdin.end();
    closeListeners();
    process.exitCode = 1;
  } finally { busy = false; }
}

async function listen(address) {
  const listener = http.createServer(handle);
  listeners.add(listener);
  listener.listen(18410, address);
  await once(listener, 'listening');
}
listen(network.client_address).catch(error => {
  report.error = error.code;
  save();
  browser.stdin.end();
  closeListeners();
  process.exitCode = 1;
});
