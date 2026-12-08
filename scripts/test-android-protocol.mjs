import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

// Pure authority/link tests require only JDK 17+, not an emulator or a running service.
const root = resolve(import.meta.dirname, '..');
const javaRoot = process.env.JAVA_HOME;
if (!javaRoot) throw new Error('Set JAVA_HOME to the supported JDK installation');
const suffix = process.platform === 'win32' ? '.exe' : '';
const source = join(root, 'third_party/moonlight-android/app/src/main/java/com/limelight/streamkit');
const output = mkdtempSync(join(tmpdir(), 'stream-kit-android-protocol-'));
try {
  execFileSync(join(javaRoot, 'bin', `javac${suffix}`), [
    '-encoding', 'UTF-8', '--release', '17', '-d', output,
    ...['WatchLink', 'ConnectionAuthority', 'AuthorityState', 'SessionContinuity', 'ConnectionLifetime'].map(name => join(source, `${name}.java`)),
    join(root, 'scripts/android/ManagedProtocolTest.java'),
    join(root, 'scripts/android/RemoteStopLifecycleTest.java'),
  ], { stdio: 'inherit', cwd: root });
  execFileSync(join(javaRoot, 'bin', `java${suffix}`), ['-cp', output, 'ManagedProtocolTest'],
    { stdio: 'inherit', cwd: root });
  execFileSync(join(javaRoot, 'bin', `java${suffix}`), ['-ea', '-cp', output, 'com.limelight.streamkit.RemoteStopLifecycleTest'],
    { stdio: 'inherit', cwd: root });
} finally {
  rmSync(output, { recursive: true, force: true });
}
