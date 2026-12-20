// Runs before (--prepare) and after `electron-builder --publish always` (see `npm run publish`).
// --prepare creates the draft release; electron-builder uploads the installer,
// its blockmap and latest.yml into it. Afterwards this checks that all three
// arrived, then publishes the draft,
// which creates the version tag at the commit the installer was built from.
// Publishing in one step avoids GitHub refusing uploads to a release whose tag
// is still being created.
'use strict';
const { execFileSync } = require('child_process');
const { version, build } = require('../package.json');

const { owner, repo } = build.publish[0];
const token = process.env.GH_TOKEN;
const tag = `v${version}`;
const api = (path, opts = {}) => fetch(`https://api.github.com/repos/${owner}/${repo}${path}`, {
  ...opts,
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'belvedere-release', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) }
});

async function releasesFor() {
  const res = await api('/releases?per_page=50');
  if (!res.ok) throw new Error(`Could not list releases (HTTP ${res.status}).`);
  return (await res.json()).filter(r => r.tag_name === tag);
}

// --prepare (before the build): create the one draft that every upload goes
// into. Without it, electron-builder uploads its files at the same moment and
// each can create a draft of its own, splitting the release in two.
async function prepare() {
  const existing = await releasesFor();
  if (existing.some(r => !r.draft)) throw new Error(`${tag} is already published. Raise "version" in package.json for a new release.`);
  if (existing.length > 1) throw new Error(`There are ${existing.length} draft releases for ${tag}. Delete them on GitHub (Releases page) and run npm run publish again.`);
  if (existing.length === 1) { console.log(`Using the existing draft release for ${tag}.`); return; }
  const res = await api('/releases', { method: 'POST', body: JSON.stringify({ tag_name: tag, name: version, draft: true, target_commitish: 'main' }) });
  if (!res.ok) throw new Error(`Could not create the draft release (HTTP ${res.status}): ${await res.text()}`);
  console.log(`Created draft release ${tag}.`);
}

async function main() {
  if (!token) throw new Error('GH_TOKEN is not set.');
  if (process.argv.includes('--prepare')) return prepare();
  const releases = await releasesFor();
  if (releases.some(r => !r.draft)) { console.log(`Release ${tag} is already published.`); return; }
  if (releases.length > 1) throw new Error(`The files were split across ${releases.length} draft releases for ${tag}. Delete them on GitHub (Releases page) and run npm run publish again.`);
  const release = releases[0];
  if (!release) throw new Error(`No draft release for ${tag} was found. Did the build's upload step run?`);

  const names = release.assets.map(a => a.name);
  const needed = [/\.exe$/i, /\.exe\.blockmap$/i, /^latest\.yml$/i];
  const missing = needed.filter(re => !names.some(n => re.test(n)));
  if (missing.length) throw new Error(`The draft release is missing files (${missing.map(String).join(', ')}). It has: ${names.join(', ') || 'nothing'}. Delete the draft on GitHub and run npm run publish again.`);

  let commit = 'main';
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a git checkout: use main */ }
  const publish = target => api(`/releases/${release.id}`, { method: 'PATCH', body: JSON.stringify({ draft: false, tag_name: tag, target_commitish: target }) });
  let done = await publish(commit);
  if (!done.ok && commit !== 'main') done = await publish('main'); // a local commit GitHub doesn't have: tag main instead
  if (!done.ok) throw new Error(`Publishing the release failed (HTTP ${done.status}): ${await done.text()}`);
  console.log(`Published ${tag}: https://github.com/${owner}/${repo}/releases/tag/${tag}`);
}

main().catch(err => { console.error(`\n  Release not published: ${err.message}\n`); process.exit(1); });
