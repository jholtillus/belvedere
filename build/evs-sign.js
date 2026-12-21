// electron-builder afterSign hook: VMP-signs the packaged Belvedere.exe with
// castlabs EVS so Widevine services play (Disney+ refuses with Error 83 without
// a valid signature, and others limit picture quality).
//
// It must be the LAST change to Belvedere.exe. electron-builder sets the icon,
// version details and Electron fuses after afterPack, which breaks a signature
// made there; afterSign runs after all of that (and after Authenticode signing,
// as castlabs requires), with or without a code-signing certificate.
//
// Uses the Windows `py` launcher first, then `python`. Skips with a warning if
// EVS is not installed, unless REQUIRE_EVS=1. After signing it verifies the
// signature, so a broken one stops the release.
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

exports.default = async function evsSign(context) {
  if (process.env.SKIP_EVS === '1') return console.log('  • EVS signing skipped (SKIP_EVS=1)');
  const name = context.packager.executableName || context.packager.appInfo.productFilename;
  const exe = path.join(context.appOutDir, process.platform === 'win32' ? `${name}.exe` : name);
  if (!fs.existsSync(exe)) return fail(`Packaged executable not found: ${exe}`);

  // EVS_PYTHON picks the interpreter (the release workflow sets it to the one it installed EVS into).
  const pythons = process.env.EVS_PYTHON ? [process.env.EVS_PYTHON] : process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'];
  const quiet = process.env.CI ? ['-n'] : []; // on a build server nobody can answer a prompt
  for (const py of pythons) {
    const r = spawnSync(py, ['-m', 'castlabs_evs.vmp', ...quiet, 'sign', exe, `${exe}.sig`], { stdio: 'inherit' });
    if (r.error && r.error.code === 'ENOENT') continue; // not installed under this name
    if (r.status === 9009) continue;                     // the Microsoft Store placeholder for "python"
    if (r.status !== 0) return fail(`castlabs EVS exited with code ${r.status}.`);
    const v = spawnSync(py, ['-m', 'castlabs_evs.vmp', ...quiet, 'verify', exe, `${exe}.sig`], { stdio: 'inherit' });
    if (v.status !== 0) return fail('The new signature did not verify.');
    return console.log(`  • EVS VMP signing complete and verified (${path.basename(exe)}.sig)`);
  }
  return fail('Python with castlabs-evs was not found.');
};

function fail(message) {
  console.warn(`  • EVS VMP signing failed: ${message} Streaming services may limit picture quality.`);
  console.warn('    Install once: py -m pip install --upgrade castlabs-evs, then: py -m castlabs_evs.account signup');
  if (process.env.REQUIRE_EVS === '1') throw new Error(message);
}
