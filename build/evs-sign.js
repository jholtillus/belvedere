// electron-builder afterPack hook: VMP-signs the packaged app with castlabs EVS
// so Widevine services play at full quality. Skips with a warning if EVS is not
// installed. (afterSign is skipped by electron-builder when there is no Windows
// code-signing certificate. If one is added later, castlabs requires VMP signing
// after code signing: move this hook to afterSign at that point.)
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
