// Checks that every outside link this site shows or cites still opens.
//   node scripts/check-links.mjs
// Runs weekly in GitHub Actions (.github/workflows/links.yml). A broken link fails
// the run, is reported as an annotation, and the workflow opens or updates one
// "Broken links" issue. No dependencies; needs Node 18+ for fetch.
//
// Links a server refuses to robots (401, 403, 429, and LinkedIn's 999) are warnings, not failures:
// a person can usually still open them. Phone numbers can't be checked by a
// robot, so the "Data last verified" date stays a human check.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'scripts/links.config.json'), 'utf8'));
const SKIP = new RegExp(CONFIG.skip.join('|'));

function filesFrom(pattern) {
  if (!pattern.includes('*')) return existsSync(join(ROOT, pattern)) ? [pattern] : [];
  const dir = pattern.slice(0, pattern.lastIndexOf('/'));
  const ext = pattern.slice(pattern.lastIndexOf('*') + 1);
  return readdirSync(join(ROOT, dir)).filter(f => f.endsWith(ext)).map(f => `${dir}/${f}`);
}

const links = new Map();
const missing = [];
for (const file of CONFIG.files.flatMap(filesFrom)) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  for (const [raw] of text.matchAll(/https:\/\/[^\s"'`<>)\]\\]+/g)) {
    const url = raw.replace(/[.,;:]+$/, '');
    if (SKIP.test(url) || url.includes('${')) continue;
    // Links to this repo's own files are checked on disk, so a new file in a pull request isn't "broken" yet.
    const own = url.match(new RegExp(`^https://github\\.com/${CONFIG.repo}/blob/main/(.+)$`));
    if (own) { if (!existsSync(join(ROOT, decodeURIComponent(own[1])))) missing.push(`${own[1]} (linked from ${file})`); continue; }
    if (!links.has(url)) links.set(url, file);
  }
}

const UA = `Mozilla/5.0 (compatible; LinkCheck/1.0; +https://github.com/${CONFIG.repo})`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function status(url) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetch(url, { method, redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (res.ok && movedToHomepage(url, res.url)) return 'moved to homepage';
      if (res.ok || method === 'GET') return res.status;
    } catch (e) {
      if (method === 'GET') return `error: ${e.cause?.code || e.name}`;
    }
  }
}

// A deep link that quietly lands on the site's homepage usually means the page is gone
// (a "soft 404"), even though the server answers 200.
function movedToHomepage(asked, landed) {
  try {
    const a = new URL(asked), b = new URL(landed);
    return a.pathname.replace(/\/$/, '') !== '' && b.pathname.replace(/\/$/, '') === '';
  } catch { return false; }
}

const broken = [...missing], blocked = [];
for (const [url, file] of links) {
  let s = await status(url);
  if (typeof s !== 'number' || s >= 500) { await sleep(5000); s = await status(url); } // one retry for flaky servers
  const line = `${s}  ${url}  (${file})`;
  // Refusals and timeouts are warnings: many sites block or slow down cloud robots that a person
  // can open fine. Missing pages, unknown domains and silent redirects to a homepage fail the run.
  const unreachable = typeof s === 'string' && /Timeout|TIMEOUT|ECONNRESET|ECONNREFUSED|UND_ERR_SOCKET/.test(s);
  // LinkedIn answers robots with a non-standard 999 even when the profile exists.
  if (s === 401 || s === 403 || s === 429 || s === 999 || unreachable) { blocked.push(line); console.log(`::warning file=${file}::Couldn't check from GitHub (${s}); open it by hand: ${url}`); }
  else if (typeof s !== 'number' || s >= 400) { broken.push(line); console.log(`::error file=${file}::Broken link (${s}): ${url}`); }
  else console.log(line);
}

const report = [
  `Checked ${links.size} outside links on ${new Date().toISOString().slice(0, 10)}.`, '',
  broken.length ? `**${broken.length} broken:**\n\n${broken.map(b => `- \`${b}\``).join('\n')}` : 'No broken links.', '',
  blocked.length ? `**${blocked.length} couldn't be checked from GitHub** (refused or timed out; open these by hand):\n\n${blocked.map(b => `- \`${b}\``).join('\n')}` : '',
].join('\n');
writeFileSync(join(ROOT, 'link-report.md'), report + '\n');

if (blocked.length) console.log(`\nWARN  ${blocked.length} link(s) couldn't be checked from GitHub.`);
if (broken.length) {
  console.log(`\nFAIL  ${broken.length} broken link(s):\n  ${broken.join('\n  ')}`);
  process.exit(1);
}
console.log(`\nPASS  ${links.size} links open.`);
