// electron-builder afterPack hook: VMP-signs the packaged Belvedere.exe with
// castlabs EVS so Widevine services play at full quality. Uses the same method
// as `npm run sign:dev` (the Windows `py` launcher first, then `python`, and the
// exact executable rather than a search for it). Skips with a warning if EVS is
// not installed, unless REQUIRE_EVS=1. (afterSign is skipped by electron-builder
// when there is no Windows code-signing certificate. If one is added later,
// castlabs requires VMP signing after code signing: move this hook to afterSign.)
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
    if (r.status === 0) return console.log(`  • EVS VMP signing complete (${path.basename(exe)}.sig)`);
    return fail(`castlabs EVS exited with code ${r.status}.`);
  }
  return fail('Python with castlabs-evs was not found.');
};

function fail(message) {
  console.warn(`  • EVS VMP signing failed: ${message} Streaming services may limit picture quality.`);
  console.warn('    Install once: py -m pip install --upgrade castlabs-evs, then: py -m castlabs_evs.account signup');
  if (process.env.REQUIRE_EVS === '1') throw new Error(message);
}
