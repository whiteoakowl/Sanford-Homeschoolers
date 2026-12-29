// Where the daily backups live (utils/siteBackup.js): a PRIVATE Supabase
// Storage bucket named "backups". Only server code holding the service-role
// key (SUPABASE_SERVICE_ROLE_KEY, a Netlify setting - never sent to a
// browser) can list or open it. Visitors and signed-in members can't: the
// bucket is created private and kept private here, and no storage policy
// grants anyone access to it.
//
// The same small interface is implemented twice: for real (Supabase) and
// in memory (tests), so the backup logic itself is tested end to end.
const { createStorageClient } = require('./storage');

const BACKUP_BUCKET = 'backups';
// Buckets never copied into the backup: the backup itself, and the
// short-lived staging area for uploads still in progress.
const SKIP_BUCKETS = new Set([BACKUP_BUCKET, 'upload-staging']);

function supabaseBackupStorage(client = createStorageClient()) {
  if (!client) return null;
  const bucket = () => client.storage.from(BACKUP_BUCKET);
  const check = (res, what) => {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  };
  return {
    kind: 'supabase',
    async ensureBucket() {
      const existing = await client.storage.getBucket(BACKUP_BUCKET);
      if (existing.error || !existing.data) {
        const made = await client.storage.createBucket(BACKUP_BUCKET, { public: false });
        if (made.error && !/already exists/i.test(made.error.message)) throw new Error(`Could not create the backups bucket: ${made.error.message}`);
        return;
      }
      // Someone made it public by hand: make it private again.
      if (existing.data.public) check(await client.storage.updateBucket(BACKUP_BUCKET, { public: false }), 'Could not make the backups bucket private');
    },
    async isPrivate() {
      const b = check(await client.storage.getBucket(BACKUP_BUCKET), 'Could not read the backups bucket');
      return b.public === false;
    },
    async put(path, buffer, contentType = 'application/octet-stream') {
      check(await bucket().upload(path, buffer, { contentType, upsert: true }), `Saving ${path} failed`);
    },
    async get(path) {
      const blob = check(await bucket().download(path), `Reading ${path} failed`);
      return Buffer.from(await blob.arrayBuffer());
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += 100) check(await bucket().remove(paths.slice(i, i + 100)), 'Deleting old backup files failed');
    },
    // Every file under a folder, walking subfolders.
    async listAll(prefix) {
      return listRecursive(client, BACKUP_BUCKET, prefix);
    },
    async signedUrl(path, seconds) {
      return check(await bucket().createSignedUrl(path, seconds, { download: true }), `Could not make a download link for ${path}`).signedUrl;
    },
    async sourceBuckets() {
      const list = check(await client.storage.listBuckets(), 'Could not list storage buckets');
      return list.map((b) => b.name).filter((name) => !SKIP_BUCKETS.has(name)).sort();
    },
    // One page of one folder: [{ name, folder: bool, size }]
    async listSource(sourceBucket, prefix, offset, limit) {
      const items = check(await client.storage.from(sourceBucket).list(prefix, { limit, offset, sortBy: { column: 'name', order: 'asc' } }), `Listing ${sourceBucket} failed`);
      return items.map((it) => ({ name: it.name, folder: !it.id, size: Number((it.metadata && it.metadata.size) || 0) }));
    },
    async getSource(sourceBucket, path) {
      const blob = check(await client.storage.from(sourceBucket).download(path), `Reading ${sourceBucket}/${path} failed`);
      return Buffer.from(await blob.arrayBuffer());
    },
  };
}

async function listRecursive(client, bucketName, prefix) {
  const out = [];
  const queue = [prefix.replace(/\/+$/, '')];
  while (queue.length) {
    const folder = queue.shift();
    for (let offset = 0; ; offset += 1000) {
      const res = await client.storage.from(bucketName).list(folder, { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } });
      if (res.error) throw new Error(`Listing ${bucketName}/${folder} failed: ${res.error.message}`);
      for (const it of res.data) {
        const full = folder ? `${folder}/${it.name}` : it.name;
        if (it.id) out.push({ path: full, size: Number((it.metadata && it.metadata.size) || 0) });
        else queue.push(full);
      }
      if (res.data.length < 1000) break;
    }
  }
  return out;
}

// Tests: everything kept in memory. `source` is { bucketName: { path: Buffer } }.
function memoryBackupStorage(source = {}) {
  const files = new Map();
  let isPublic = false;
  return {
    kind: 'memory',
    files,
    source,
    makePublic() { isPublic = true; },
    async ensureBucket() { isPublic = false; },
    async isPrivate() { return !isPublic; },
    async put(path, buffer) { files.set(path, Buffer.from(buffer)); },
    async get(path) {
      if (!files.has(path)) throw new Error(`Reading ${path} failed: not found`);
      return Buffer.from(files.get(path));
    },
    async remove(paths) { for (const p of paths) files.delete(p); },
    async listAll(prefix) {
      const p = prefix.replace(/\/+$/, '') + '/';
      return [...files.keys()].filter((k) => k.startsWith(p)).sort().map((k) => ({ path: k, size: files.get(k).length }));
    },
    async signedUrl(path, seconds) { return `memory://${path}?expires=${seconds}`; },
    async sourceBuckets() { return Object.keys(source).filter((b) => !SKIP_BUCKETS.has(b)).sort(); },
    async listSource(bucketName, prefix, offset, limit) {
      const base = prefix ? `${prefix}/` : '';
      const seen = new Map();
      for (const key of Object.keys(source[bucketName] || {}).sort()) {
        if (!key.startsWith(base)) continue;
        const rest = key.slice(base.length);
        const slash = rest.indexOf('/');
        if (slash === -1) seen.set(rest, { name: rest, folder: false, size: source[bucketName][key].length });
        else if (!seen.has(rest.slice(0, slash))) seen.set(rest.slice(0, slash), { name: rest.slice(0, slash), folder: true, size: 0 });
      }
      return [...seen.values()].slice(offset, offset + limit);
    },
    async getSource(bucketName, path) {
      const b = (source[bucketName] || {})[path];
      if (!b) throw new Error(`Reading ${bucketName}/${path} failed: not found`);
      return Buffer.from(b);
    },
  };
}

module.exports = { BACKUP_BUCKET, SKIP_BUCKETS, supabaseBackupStorage, memoryBackupStorage };
