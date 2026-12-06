#!/usr/bin/env node
/**
 * HEAD-checks a sample of the media URLs a running backend returns, and the derived thumbnail/poster/stream URLs
 * (src/common/utils/media-url.ts). Prints the status code of each. Exits 1 if any derived URL is not 2xx.
 *
 *   node scripts/check-media-urls.mjs [--base=http://localhost:4060/api/v1] [--sample=3]
 */
const arg = (k, d) => (process.argv.find((x) => x.startsWith(`--${k}=`)) ?? `--${k}=${d}`).split('=').slice(1).join('=');
const BASE = arg('base', 'http://localhost:4060/api/v1');
const SAMPLE = Number(arg('sample', 3));
const get = async (p) => (await (await fetch(BASE + p)).json()).data;

const targets = []; // { type, field, url }
const add = (type, field, url) => { if (typeof url === 'string' && url.startsWith('http')) targets.push({ type, field, url }); };

const [reels, stories, kitchens, meals, banners] = await Promise.all([
  get('/reels?limit=8'), get('/stories'), get('/kitchens?limit=8'), get('/meals?limit=8'), get('/home/banners'),
]);
for (const r of (reels.items ?? []).slice(0, SAMPLE)) { add('reel', 'videoUrl', r.videoUrl); add('reel', 'posterUrl', r.posterUrl); add('reel', 'thumbnailUrl', r.thumbnailUrl); add('reel', 'streamUrl', r.streamUrl); }
for (const g of stories.slice(0, SAMPLE)) for (const s of g.items.slice(0, 1)) { add('story', 'mediaUrl', s.mediaUrl); add('story', 'thumbnailUrl', s.thumbnailUrl); add('story', 'posterUrl', s.posterUrl); add('story', 'streamUrl', s.streamUrl); }
for (const k of (kitchens.items ?? []).slice(0, SAMPLE)) { add('kitchen', 'logoUrl', k.logoUrl); add('kitchen', 'logoThumbUrl', k.logoThumbUrl); add('kitchen', 'coverImage', k.coverImage); add('kitchen', 'coverThumbUrl', k.coverThumbUrl); }
for (const m of (meals.items ?? []).slice(0, SAMPLE)) { add('meal', 'image', m.image); add('meal', 'thumbnailUrl', m.thumbnailUrl); }
for (const b of (banners ?? []).slice(0, SAMPLE)) { add('banner', 'imageUrl', b.imageUrl); add('banner', 'imageThumbUrl', b.imageThumbUrl); }

let bad = 0;
const derived = new Set(['posterUrl', 'thumbnailUrl', 'streamUrl', 'logoThumbUrl', 'coverThumbUrl', 'imageThumbUrl']);
for (const t of targets) {
  let status = 'ERR'; let ct = '';
  try { const r = await fetch(t.url, { method: 'HEAD', redirect: 'follow' }); status = r.status; ct = r.headers.get('content-type') ?? ''; } catch (e) { status = String(e.cause?.code ?? e.message); }
  const ok = typeof status === 'number' && status < 400;
  if (!ok && derived.has(t.field)) bad++;
  console.log(`${ok ? 'OK ' : 'BAD'} ${String(status).padEnd(4)} ${t.type.padEnd(7)} ${t.field.padEnd(14)} ${ct.padEnd(16)} ${t.url.slice(0, 110)}`);
}
console.log(`\n${targets.length} URLs checked, ${bad} derived URL(s) failing`);
process.exit(bad ? 1 : 0);
