// Runs after `electron-builder --publish always` (see `npm run publish`).
// electron-builder uploads the installer, its blockmap and latest.yml to a
// draft release. This checks that all three arrived, then publishes the draft,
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

async function main() {
  if (!token) throw new Error('GH_TOKEN is not set.');
  const res = await api('/releases?per_page=30');
  if (!res.ok) throw new Error(`Could not list releases (HTTP ${res.status}).`);
  const releases = await res.json();
  const release = releases.find(r => r.tag_name === tag || r.name === version || r.name === tag);
  if (!release) throw new Error(`No release for ${tag} was found. Did the build's upload step run?`);
  if (!release.draft) { console.log(`Release ${tag} is already published.`); return; }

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
