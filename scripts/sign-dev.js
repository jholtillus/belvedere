// VMP-signs the Electron used by `npm start`, so Netflix (which refuses
// unsigned players) plays during development as it does in the installed app.
// Needs castlabs EVS once: pip install --upgrade castlabs-evs, then
// python -m castlabs_evs.account signup (or reauth). Run again after npm ci.
const path = require('path');
const { spawnSync } = require('child_process');

const fs = require('fs');

// The Electron executable npm start runs (require('electron') gives its path).
let bin;
try { bin = require('electron'); } catch { bin = null; }
if (!bin || !fs.existsSync(bin)) {
  const dist = path.join(__dirname, '..', 'node_modules', 'electron', 'dist');
  const found = fs.existsSync(dist) ? fs.readdirSync(dist).filter(f => /\.exe$/i.test(f)) : [];
  console.error(`The Electron program was not found${bin ? ` at ${bin}` : ''}.`);
  console.error(found.length ? `Programs in ${dist}: ${found.join(', ')}` : `${dist} has no .exe files.`);
  console.error('Run npm ci to reinstall it, then npm run sign:dev again.');
  process.exit(1);
}
// On Windows the py launcher comes first: "python" may be the Microsoft Store
// placeholder, which only prints "Python was not found" (exit code 9009).
const pythons = process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];

for (const py of pythons) {
  // Sign the executable itself; its signature goes next to it as <name>.sig.
  const r = spawnSync(py, ['-m', 'castlabs_evs.vmp', 'sign', bin, `${bin}.sig`], { stdio: 'inherit' });
  if ((r.error && r.error.code === 'ENOENT') || r.status === 9009) continue; // not installed: try the next launcher
  if (r.status === 0) { console.log('Signed. Restart Belvedere (npm start).'); process.exit(0); }
  console.error('\nSigning failed. If castlabs EVS is not set up yet, run:\n  py -m pip install --upgrade castlabs-evs\n  py -m castlabs_evs.account signup\nthen npm run sign:dev again.');
  process.exit(1);
}
console.error('Python was not found. Install it with: winget install Python.Python.3.13 — then open a new PowerShell window and run npm run sign:dev again.');
process.exit(1);
