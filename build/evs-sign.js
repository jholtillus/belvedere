// electron-builder afterSign hook: VMP-signs the packaged app with castlabs EVS
// so Widevine services play at full quality. Runs after Windows code signing,
// which castlabs requires. Skips with a warning if EVS is not installed.
const { execFileSync } = require('child_process');

exports.default = async function evsSign(context) {
  if (process.env.SKIP_EVS === '1') return console.log('  • EVS signing skipped (SKIP_EVS=1)');
  const python = process.platform === 'win32' ? 'python' : 'python3';
  try {
    execFileSync(python, ['-m', 'castlabs_evs.vmp', 'sign-pkg', context.appOutDir], { stdio: 'inherit' });
    console.log('  • EVS VMP signing complete');
  } catch (err) {
    console.warn('  • EVS VMP signing failed or castlabs-evs is not installed. Streaming services may limit quality or refuse playback.');
    console.warn('    Install: pip install --upgrade castlabs-evs, then: python -m castlabs_evs.account signup');
    if (process.env.REQUIRE_EVS === '1') throw err;
  }
};
