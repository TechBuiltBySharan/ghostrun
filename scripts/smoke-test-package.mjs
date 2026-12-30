import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

// Installs the actual npm tarball into a scratch project and runs it — catches packaging
// breakage (missing files, broken bin scripts, prepublishOnly failures) that the source-tree
// test suite never exercises.

console.log('\n  GhostRun packaging smoke test\n');

const packOutput = execSync('npm pack --json', { encoding: 'utf8' });
const [{ filename }] = JSON.parse(packOutput);
const tarballPath = path.resolve(filename);

const scratchDir = mkdtempSync(path.join(tmpdir(), 'ghostrun-smoke-'));

try {
  execSync('npm init -y', { cwd: scratchDir, stdio: 'ignore' });
  execSync(`npm install "${tarballPath}"`, { cwd: scratchDir, stdio: 'inherit' });

  const binName = process.platform === 'win32' ? 'ghostrun.cmd' : 'ghostrun';
  const bin = path.join(scratchDir, 'node_modules', '.bin', binName);

  const version = execSync(`"${bin}" --version`, { cwd: scratchDir, encoding: 'utf8' });
  console.log(`  ✓ ghostrun --version → ${version.trim()}`);

  assert.equal(version.trim(), JSON.parse(readFileSync('package.json', 'utf8')).version);
  // The installed consumer deliberately has no browser. Doctor must fail closed
  // while still establishing that the native addon and workspace are healthy.
  mkdirSync(path.join(scratchDir, '.ghostrun'));
  writeFileSync(path.join(scratchDir, '.ghostrun', 'config.json'),
    JSON.stringify({ version: '1.0', policies: { allowAiInCi: 'off' } }));
  const home = path.join(scratchDir, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home,
    PLAYWRIGHT_BROWSERS_PATH: path.join(scratchDir, 'missing-browser-cache') };
  const doctor = spawnSync(process.execPath,
    [path.join(scratchDir, 'node_modules', 'ghostrun-cli', 'ghostrun.js'), 'doctor'],
    { cwd: scratchDir, env, encoding: 'utf8' });
  assert.ifError(doctor.error);
  const plain = doctor.stdout.replace(/\x1b\[[0-9;]*m/g, '');
  assert.equal(doctor.status, 1, plain + doctor.stderr);
  assert.match(plain, /\[\s*OK\s*\] Node\.js >= 22\.14\.0 and Node-API >= 10/);
  assert.match(plain, /\[\s*OK\s*\] Project database/);
  assert.match(plain, /\[\s*OK\s*\] Project workspace initialised/);
  assert.match(plain, /\[\s*FAIL\s*\] Playwright Chromium browser/);
  assert.equal((plain.match(/\[\s*FAIL\s*\]/g) || []).length, 1, plain);
  console.log('  ✓ ghostrun doctor verifies native workspace and correctly fails without Chromium');

  console.log('\n  Packaging smoke test passed — the published tarball installs and runs.\n');
} finally {
  rmSync(tarballPath, { force: true });
  rmSync(scratchDir, { recursive: true, force: true });
}
