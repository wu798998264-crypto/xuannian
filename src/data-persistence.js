const fs = require('fs');
const path = require('path');

function uniqueTargets(targets = []) {
  if (!Array.isArray(targets) || !targets.length) throw new TypeError('Missing persistence target');
  const seen = new Set();
  return targets.filter((target) => {
    if (typeof target !== 'string' || !target.trim()) throw new TypeError('Invalid persistence target');
    const resolved = path.resolve(target);
    const key = process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function temporaryPath(file, label = 'tmp') {
  return `${file}.${label}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function renameWithRetry(source, target) {
  // Windows may briefly lock a file being indexed. Never unlink a valid
  // destination to work around a rename failure: a second failure would
  // otherwise leave neither the old nor the new version in place.
  for (let attempt = 0; ; attempt++) {
    try { return await fs.promises.rename(source, target); }
    catch (error) {
      if (attempt >= 4 || !['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 25 * (2 ** attempt)));
    }
  }
}

function replaceFileSync(source, target) {
  fs.renameSync(source, target);
}

async function createBackup(file) {
  try {
    await fs.promises.access(file, fs.constants.F_OK);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const backup = `${file}.bak`;
  const backupTemp = temporaryPath(backup, 'tmp');
  try {
    await fs.promises.copyFile(file, backupTemp);
    await renameWithRetry(backupTemp, backup);
  } finally {
    await fs.promises.unlink(backupTemp).catch(() => {});
  }
}

function createBackupSync(file) {
  try { fs.accessSync(file, fs.constants.F_OK); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const backup = `${file}.bak`;
  const backupTemp = temporaryPath(backup, 'tmp');
  try {
    fs.copyFileSync(file, backupTemp);
    replaceFileSync(backupTemp, backup);
  } finally {
    try {
      fs.unlinkSync(backupTemp);
    } catch {}
  }
}

// writev may finish part way through a buffer (including on a volume with
// little free space). Never sync or promote the file until every byte landed.
async function writeChunks(handle, chunks) {
  let index = 0;
  let offset = 0;
  while (index < chunks.length) {
    const batch = chunks.slice(index, index + 512);
    if (offset) batch[0] = batch[0].subarray(offset);
    const { bytesWritten } = await handle.writev(batch);
    if (!(bytesWritten > 0)) throw Error('Incomplete record journal write');
    offset += bytesWritten;
    while (index < chunks.length && offset >= chunks[index].length) {
      offset -= chunks[index++].length;
    }
  }
}

async function writeJsonAtomic(file, serialized, options = {}) {
  const target = path.resolve(file);
  const temp = temporaryPath(target);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  let handle;
  try {
    handle = await fs.promises.open(temp, 'wx');
    if (Array.isArray(serialized)) await writeChunks(handle, serialized);
    else await handle.writeFile(serialized, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    if (options.backup !== false) await createBackup(target);
    await renameWithRetry(temp, target);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temp).catch(() => {});
  }
}

function writeJsonAtomicSync(file, serialized, options = {}) {
  const target = path.resolve(file);
  const temp = temporaryPath(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let descriptor;
  try {
    descriptor = fs.openSync(temp, 'wx');
    fs.writeFileSync(descriptor, serialized, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = null;
    if (options.backup !== false) createBackupSync(target);
    replaceFileSync(temp, target);
  } finally {
    if (descriptor !== undefined && descriptor !== null) {
      try {
        fs.closeSync(descriptor);
      } catch {}
    }
    try {
      fs.unlinkSync(temp);
    } catch {}
  }
}

function parseJsonFileSync(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { ok: true, value: JSON.parse(raw) };
  } catch (error) {
    return { ok: false, error };
  }
}

function readJsonWithRecoverySync(file, fallback, options = {}) {
  const primary = parseJsonFileSync(file);
  if (primary.ok) return primary.value;
  const backupFile = `${file}.bak`;
  const backup = parseJsonFileSync(backupFile);
  if (!backup.ok) return fallback;
  if (options.restore !== false) {
    try {
      writeJsonAtomicSync(file, JSON.stringify(backup.value), { backup: false });
    } catch {}
  }
  options.onRecover?.({ file, backupFile, primaryError: primary.error });
  return backup.value;
}

class CoalescedAtomicJsonWriter {
  constructor(options = {}) {
    this.pending = null;
    this.running = false;
    this.sequence = 0;
    this.persistedSequence = 0;
    this.waiters = [];
    this.writeCount = 0;
    this.lastFailure = null;
    this.onError = typeof options.onError === 'function' ? options.onError : null;
  }

  enqueue(targets, serialized) {
    // Reject invalid requests before they can displace a valid pending write.
    try { targets = uniqueTargets(targets); }
    catch (error) { return Promise.reject(error); }
    const sequence = ++this.sequence;
    this.lastFailure = null;
    const promise = new Promise((resolve, reject) => {
      this.waiters.push({ sequence, resolve, reject });
    });
    this.pending = { sequence, targets, serialized };
    queueMicrotask(() => this.drain());
    return promise;
  }

  flush() {
    const sequence = this.sequence;
    if (!sequence || this.persistedSequence >= sequence) return Promise.resolve();
    if (this.lastFailure?.sequence >= sequence) return Promise.reject(this.lastFailure.error);
    return new Promise((resolve, reject) => {
      this.waiters.push({ sequence, resolve, reject });
      queueMicrotask(() => this.drain());
    });
  }

  hasPending() {
    return this.running || !!this.pending || this.persistedSequence < this.sequence;
  }

  resolveWaiters(sequence) {
    const remaining = [];
    for (const waiter of this.waiters) {
      if (waiter.sequence <= sequence) waiter.resolve();
      else remaining.push(waiter);
    }
    this.waiters = remaining;
  }

  rejectWaiters(sequence, error) {
    const remaining = [];
    for (const waiter of this.waiters) {
      if (waiter.sequence <= sequence) waiter.reject(error);
      else remaining.push(waiter);
    }
    this.waiters = remaining;
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending) {
        const job = this.pending;
        this.pending = null;
        try {
          const bytes = typeof job.serialized === 'function' ? await job.serialized() : job.serialized;
          // If one destination fails, its sibling may still be renaming a
          // large file. Finish the entire revision before starting the next
          // one, or that late rename could overwrite newer records.
          if (job.targets.length === 1) {
            await writeJsonAtomic(job.targets[0], bytes);
          } else {
            const results = await Promise.allSettled(job.targets.map(target => writeJsonAtomic(target, bytes)));
            const failure = results.find(result => result.status === 'rejected');
            if (failure) throw failure.reason;
          }
          this.writeCount += 1;
          this.persistedSequence = job.sequence;
          this.lastFailure = null;
          this.resolveWaiters(job.sequence);
        } catch (error) {
          // Logging must never keep callers or the quit guard waiting forever.
          try { Promise.resolve(this.onError?.(error)).catch(() => {}); } catch {}
          if (!this.pending) {
            this.lastFailure = { sequence: job.sequence, error };
            this.rejectWaiters(job.sequence, error);
          }
        }
      }
    } finally {
      this.running = false;
      if (this.pending) queueMicrotask(() => this.drain());
    }
  }
}

module.exports = {
  renameWithRetry,
  CoalescedAtomicJsonWriter,
  readJsonWithRecoverySync,
  writeJsonAtomic,
  writeJsonAtomicSync,
};
