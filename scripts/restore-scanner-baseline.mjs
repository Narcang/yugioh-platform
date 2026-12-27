import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Reuse the verified release corpus. Once published, the official site is the
// primary source; our immutable tested preview bootstraps the first release.
// These are reference images, never camera/user images.
const origins = ['https://www.playtcg.online', 'https://yugioh-platform-6o3m461oc-narcangs-projects.vercel.app'];
const hashes = {
 yugioh: '55bd6cf8c66ca144c3e9732d0a3e7dba26db669257ddce4ebd8b00b696ad88dc',
 pokemon: '17c0406b09dedcb4d7a10f2487cd1dd6119d8c79b59f60b1d369c35b9215e539',
 magic: '756aba1ccd1fda7980103953a152ec9101352689b778fba754d18146ccfe09d7',
 onepiece: 'f0ab293ff849ef00d224b721bc9166499e6d7a932b4dcf1c945a2ce717122e4c',
 dragonball: '006b87f4858f520d5eb866cea965e684ad3abfb77a2c67a0c66f2409b20d819a',
 riftbound: '001e83eab94e762521d375e9baa0a5418d3cad41d4ce0b42a3af8870e18ed8e8',
};

export async function restoreScannerBaseline(game, outputRoot = 'public/scanner') {
 if (!Object.hasOwn(hashes, game)) return false;
 const controller = new AbortController();
 const out = path.resolve(outputRoot, game);
 let origin;
 async function download(file) {
  const response = await fetch(`${origin}/scanner/${game}/${file}`, {
   redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
 }
 try {
  let bytes;
  for (const candidate of origins) {
   origin = candidate;
   try {
    const data = await download('index.json');
    if (createHash('sha256').update(data).digest('hex') === hashes[game]) { bytes = data; break; }
   } catch { /* Try the next owned reference source. */ }
  }
  if (!bytes) throw Error('Verified reference snapshot unavailable');
  const index = JSON.parse(bytes);
  const version = game === 'yugioh' || game === 'pokemon' ? 2 : 1;
  if (index.version !== version || !Array.isArray(index.entries)) throw Error('Incompatible baseline');
  const groups = new Map();
  for (const entry of index.entries) {
   if (!Number.isSafeInteger(entry.shard) || entry.shard < 0 || entry.shard > 10000) throw Error('Invalid shard');
   if (!groups.has(entry.shard)) groups.set(entry.shard, []);
   groups.get(entry.shard).push(entry.artId);
  }
  const jobs = [...groups]; let cursor = 0, completed = 0;
  await fs.mkdir(out, { recursive: true });
  async function worker() {
   while (cursor < jobs.length) {
    const [shard, ids] = jobs[cursor++], data = await download(`refs-${shard}.json`);
    if (data.length > 2 * 1024 * 1024) throw Error('Oversized reference pack');
    const pack = JSON.parse(data);
    if (ids.some(id => typeof pack[id] !== 'string' || !pack[id].length)) throw Error('Incomplete reference pack');
    await fs.writeFile(path.join(out, `refs-${shard}.json`), data);
    completed++;
    if (completed % 500 === 0 || completed === jobs.length) console.log(`${game} restored: ${completed}/${jobs.length} packs`);
   }
  }
  await Promise.all(Array.from({ length: 32 }, worker));
  await fs.writeFile(path.join(out, 'index.json'), bytes);
  console.log(`${game}: reused verified baseline (${index.entries.length} references)`);
  return true;
 } catch (error) {
  controller.abort();
  console.warn(`${game}: baseline unavailable (${error.message}); rebuilding from source`);
  return false;
 }
}
