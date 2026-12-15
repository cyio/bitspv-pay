import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { execSync } from 'node:child_process';

const pkg = JSON.parse(readFileSync('package.json', 'utf-8'));
const version = pkg.version;
const gitHash = execSync('git rev-parse --short HEAD').toString().trim();

// The bundle embeds the commit time, not the build time, so the artifact is
// reproducible (same commit -> same bytes -> same SHA256). Say which timestamp
// went in, and warn loudly when the tree is dirty: such a build can never be
// reproduced from the commit, so its hash proves nothing.
const commitTime = execSync('git log -1 --format=%cI').toString().trim();
const dirty = execSync('git status --porcelain').toString().trim().length > 0;

const srcPath = 'dist-offline/index.offline.html';
const destName = `bitspv-pay-offline-v${version}-${gitHash}.html`;
const destPath = `dist-offline/${destName}`;

const content = readFileSync(srcPath);
const hash = createHash('sha256').update(content).digest('hex');

renameSync(srcPath, destPath);
writeFileSync(`dist-offline/${destName}.sha256`, `${hash}  ${destName}\n`);

console.log(`\n✓ ${destPath}`);
console.log(`Commit: ${gitHash} (${commitTime})`);
if (dirty) console.log('⚠  Working tree is dirty — this artifact cannot be rebuilt from the commit.');
console.log(`SHA256: ${hash}\n`);
console.log(`Verify: shasum -a 256 -c dist-offline/${destName}.sha256`);
