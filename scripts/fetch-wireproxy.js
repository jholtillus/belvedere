// Downloads wireproxy (https://github.com/pufferffish/wireproxy, ISC licence), which runs the
// region connection's WireGuard tunnel. Pinned to a release and checked against its SHA-256.
// Runs after `npm install` (a failure only warns) and before `npm run dist` (a failure stops the build).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const VERSION = 'v1.1.3';
const ASSETS = {
  win32: { file: 'wireproxy_windows_amd64.tar.gz', sha256: 'bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f', bin: 'wireproxy.exe' },
  linux: { file: 'wireproxy_linux_amd64.tar.gz', sha256: 'e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c', bin: 'wireproxy' }
};
const required = process.argv.includes('--required');
const dir = path.join(__dirname, '..', 'vendor', 'wireproxy');
const marker = path.join(dir, 'VERSION');

async function main() {
  const asset = ASSETS[process.platform];
  if (!asset) throw new Error(`No wireproxy build is configured for ${process.platform}.`);
  if (fs.existsSync(path.join(dir, asset.bin)) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === `${VERSION} ${asset.file}`) return;

  const url = `https://github.com/pufferffish/wireproxy/releases/download/${VERSION}/${asset.file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) from ${url}`);
  const data = Buffer.from(await res.arrayBuffer());
  const hash = crypto.createHash('sha256').update(data).digest('hex');
  if (hash !== asset.sha256) throw new Error(`Checksum mismatch for ${asset.file}: expected ${asset.sha256}, got ${hash}`);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, asset.file);
  fs.writeFileSync(archive, data);
  execFileSync('tar', ['-xzf', archive, '-C', dir]); // tar ships with Windows 10 and later
  fs.rmSync(archive);
  if (!fs.existsSync(path.join(dir, asset.bin))) throw new Error('wireproxy was not found in the downloaded archive.');
  fs.writeFileSync(marker, `${VERSION} ${asset.file}\n`);
  console.log(`wireproxy ${VERSION} ready in vendor/wireproxy`);
}

main().catch(err => {
  console.warn(`wireproxy: ${err.message}`);
  if (required) process.exit(1);
  console.warn('The region connection will be unavailable until this succeeds. Run: node scripts/fetch-wireproxy.js');
});
