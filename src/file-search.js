const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('node:net');
const { spawn, execFile } = require('child_process');

const EVERYTHING_INSTANCE = 'XuanNianSearch';
const EVERYTHING_SERVICE_NAME = `Everything (${EVERYTHING_INSTANCE})`;
const MAX_QUERY_LENGTH = 240;
const MAX_RESULTS = 2000;
const DEFAULT_RESULTS = 300;
const FILE_TYPE_EXTENSIONS = require('./file-types');
const FILE_TYPE_SEARCH_TERMS = Object.freeze(Object.fromEntries(
  Object.entries(FILE_TYPE_EXTENSIONS).map(([kind, extensions]) => [kind, `ext:${[...extensions].join(';')}`]),
));
const WINDOWS_BINARY_HASHES = {
  'Everything.exe': 'f191f756996a14a11e5445fa7103d302efd510cf2fbf920e6c0c8ed51d512e36',
  'es.exe': '9a9b851f9da14a29626126d9b5f8ef71b569b3cf7e3e70bfbf57f4f00a9b9383',
};

function clampLimit(value) {
  const parsed = Number(value || DEFAULT_RESULTS);
  if (!Number.isFinite(parsed)) return DEFAULT_RESULTS;
  return Math.max(1, Math.min(MAX_RESULTS, Math.round(parsed)));
}

function normalizeQuery(value) {
  return String(value || '')
    .replace(/[\0\r\n]+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
}

function normalizeOptions(options = {}) {
  const type = ['all', 'file', 'folder', 'document', 'image', 'video', 'audio'].includes(options.type) ? options.type : 'all';
  const sort = ['name', 'path', 'size', 'modified'].includes(options.sort) ? options.sort : 'name';
  const direction = options.direction === 'desc' ? 'desc' : 'asc';
  return { type, sort, direction, limit: clampLimit(options.limit) };
}

function fileTypeForPath(filePath) {
  const extension = path.extname(String(filePath || '')).slice(1).toLowerCase();
  if (!extension) return '';
  for (const [kind, extensions] of Object.entries(FILE_TYPE_EXTENSIONS)) {
    if (extensions.has(extension)) return kind;
  }
  return '';
}

function addFileType(item) {
  if (!item || item.kind === 'folder') return item;
  const fileType = fileTypeForPath(item.path || item.name);
  return fileType ? { ...item, fileType } : item;
}

function matchesResultType(item, type) {
  if (type === 'all') return true;
  if (type === 'file' || type === 'folder') return item?.kind === type;
  return item?.kind === 'file' && fileTypeForPath(item.path || item.name) === type;
}

function fileSearchTermForType(type) {
  return FILE_TYPE_SEARCH_TERMS[type] || '';
}

function powershellSingleQuote(value) {
  return `'${String(value || '').replace(/'/g, "''")}'`;
}

function buildWindowsServiceInstallScript(setupHelperPath, everythingPath) {
  const encodedEnginePath = Buffer.from(String(everythingPath || ''), 'utf8').toString('base64');
  return [
    `$process = Start-Process -FilePath ${powershellSingleQuote(setupHelperPath)}`,
    `-ArgumentList @('--install-service-base64',${powershellSingleQuote(encodedEnginePath)},'${EVERYTHING_INSTANCE}')`,
    '-Verb RunAs -WindowStyle Hidden -Wait -PassThru;',
    'if ($process) { exit $process.ExitCode } else { exit 1 }',
  ].join(' ');
}

function parseDelimited(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  row.push(field.replace(/\r$/, ''));
  if (row.some((value) => value !== '')) rows.push(row);
  return rows;
}

function normalizedHeader(value) {
  return String(value || '').toLowerCase().replace(/[^a-z]/g, '');
}

function parseEverythingCsv(text, type = 'all') {
  const rows = parseDelimited(text);
  if (rows.length < 2) return [];
  const headers = rows[0].map(normalizedHeader);
  const indexOf = (...names) => headers.findIndex((value) => names.includes(value));
  const nameIndex = indexOf('name', 'filename');
  const pathIndex = indexOf('path');
  const sizeIndex = indexOf('size');
  const modifiedIndex = indexOf('datemodified', 'modified');
  const attributesIndex = indexOf('attributes', 'attribs', 'attrib');
  if (nameIndex < 0) return [];
  const results = [];
  for (const columns of rows.slice(1)) {
    const name = String(columns[nameIndex] || '');
    const directory = pathIndex >= 0 ? String(columns[pathIndex] || '') : '';
    if (!name) continue;
    const fullPath = directory ? path.win32.join(directory, name) : name;
    const attributes = attributesIndex >= 0 ? String(columns[attributesIndex] || '') : '';
    const rawSize = sizeIndex >= 0 ? String(columns[sizeIndex] || '').replace(/,/g, '').trim() : '';
    const size = rawSize !== '' && Number.isFinite(Number(rawSize)) ? Number(rawSize) : null;
    const modifiedText = modifiedIndex >= 0 ? String(columns[modifiedIndex] || '').trim() : '';
    const modifiedAt = modifiedText && !Number.isNaN(Date.parse(modifiedText)) ? Date.parse(modifiedText) : null;
    results.push(addFileType({
      path: fullPath,
      name,
      directory,
      // es leaves Size blank for folders but prints "0" for empty files.
      // An explicit type or legacy Attributes column is more authoritative.
      kind: (type === 'folder' || (type === 'all' && (attributesIndex >= 0
        ? /d/i.test(attributes) : sizeIndex >= 0 && rawSize === ''))) ? 'folder' : 'file',
      size,
      modifiedAt,
    }));
  }
  return results;
}

const compareNames = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare;

function compareResults(a, b, sort, direction) {
  let result = 0;
  if (sort === 'size') result = Number(a.size ?? -1) - Number(b.size ?? -1);
  else if (sort === 'modified') result = Number(a.modifiedAt || 0) - Number(b.modifiedAt || 0);
  else if (sort === 'path') result = compareNames(a.directory || '', b.directory || '');
  else result = compareNames(a.name || '', b.name || '');
  if (result === 0) result = compareNames(a.path || '', b.path || '');
  return direction === 'desc' ? -result : result;
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function runCapture(executable, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer;
    const child = spawn(executable, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options.spawnOptions,
    });
    options.onChild?.(child);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ code: -1, stdout, stderr, timedOut: true });
    }, Math.max(250, Number(options.timeout || 5000)));
    child.on('error', (error) => finish({ code: -1, stdout, stderr: error.message, error }));
    child.on('close', (code) => finish({ code: Number(code ?? -1), stdout, stderr }));
  });
}

// Redirected es.exe stdout uses the Windows console code page, even with
// -utf8-bom. Its export mode writes UTF-8. An ephemeral, random named pipe
// gives us that byte stream without saving any result paths to a temp file.
async function captureEverythingCsv(executable, args, options) {
  const pipe = '\\\\.\\pipe\\xuannian-es-' + crypto.randomUUID();
  let socket, timer, complete;
  const drained = new Promise(resolve => { complete = resolve; });
  const server = net.createServer(connection => {
    if (socket) { connection.destroy(); return; }
    socket = connection;
    const chunks = [];
    let bytes = 0;
    connection.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) { complete(null); connection.destroy(); return; }
      chunks.push(chunk);
    });
    connection.once('end', () => complete(Buffer.concat(chunks, bytes).toString('utf8')));
    connection.once('error', () => complete(null));
    connection.once('close', () => complete(null));
  });
  try {
    await new Promise((resolve, reject) => {
      server.on('error', error => { reject(error); complete(null); });
      server.listen(pipe, resolve);
    });
    if (options.canceled()) return { code: -1 };
    const result = await runCapture(executable, ['-export-csv', pipe, '-utf8-bom', ...args], options);
    if (result.code !== 0) return result;
    timer = setTimeout(() => complete(null), 750);
    const stdout = await drained;
    return stdout === null ? { code: -1 } : { ...result, stdout };
  } catch (error) {
    return { code: -1, error };
  } finally {
    clearTimeout(timer);
    socket?.destroy();
    server.close();
  }
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

class FileSearchService {
  constructor(options = {}) {
    this.platform = options.platform || process.platform;
    this.userDataPath = options.userDataPath || '';
    this.resourcesPath = options.resourcesPath || process.resourcesPath || '';
    this.appPath = options.appPath || process.cwd();
    this.isPackaged = !!options.isPackaged;
    this.activeQuery = null;
    this.queryGeneration = 0;
    this.managedClient = null;
    this.windowsStatusFlight = null;
    this.connectionFailures = 0;
    this.closed = false;
    this.log = options.log || (() => {});
    this.activeWindowsInstance = null;
    this.lastWindowsStatus = null;
    this.lastWindowsStatusAt = 0;
    this.windowsEngine = null;
    this.helperProcess = null;
    this.helperStartPromise = null;
    this.helperStartResolve = null;
    this.helperStartReject = null;
    this.helperStartTimer = null;
    this.helperStdoutBuffer = '';
    this.helperPending = new Map();
    this.helperRequestId = 0;
    this.catalogSupported = false;
  }

  windowsResourceDirectory() {
    return this.isPackaged
      ? path.join(this.resourcesPath, 'search-engine', 'windows')
      : path.join(this.appPath, 'vendor', 'everything', 'windows');
  }

  windowsEngineDirectory() {
    return path.join(this.userDataPath, 'search-engine');
  }

  windowsHelperSource() {
    return this.isPackaged
      ? path.join(this.resourcesPath, 'native', 'XuanNianFileSearchHelper.exe')
      : path.join(this.appPath, 'src', 'native', 'XuanNianFileSearchHelper.exe');
  }

  windowsSetupHelperSource() {
    return this.isPackaged
      ? path.join(this.resourcesPath, 'native', '玄念全盘查找初始化.exe')
      : path.join(this.appPath, 'src', 'native', 'XuanNianSearchSetup.exe');
  }

  ensureWindowsEngineFiles() {
    if (this.platform !== 'win32') return null;
    if (this.windowsEngine && Object.values(this.windowsEngine).every((file) => fs.existsSync(file))) {
      return this.windowsEngine;
    }
    const sourceDirectory = this.windowsResourceDirectory();
    const targetDirectory = this.windowsEngineDirectory();
    fs.mkdirSync(targetDirectory, { recursive: true });
    for (const fileName of ['Everything.exe', 'es.exe', 'LICENSE-Everything.txt', 'LICENSE-ES.txt']) {
      const source = path.join(sourceDirectory, fileName);
      const target = path.join(targetDirectory, fileName);
      if (!fs.existsSync(source)) throw new Error(`搜索引擎资源缺失：${fileName}`);
      const expectedHash = WINDOWS_BINARY_HASHES[fileName];
      const currentMatches = fs.existsSync(target) && (!expectedHash || sha256File(target) === expectedHash);
      if (!currentMatches) fs.copyFileSync(source, target);
    }
    const helperSource = this.windowsHelperSource();
    if (!fs.existsSync(helperSource)) throw new Error('搜索助手资源缺失');
    // A helper from a previous installation can still be draining its last
    // response. Never replace a live executable, or fall back to that old copy.
    const helperHash = sha256File(helperSource);
    const helperTarget = path.join(targetDirectory, `XuanNianFileSearchHelper-${helperHash.slice(0, 12)}.exe`);
    if (!fs.existsSync(helperTarget) || sha256File(helperTarget) !== helperHash) fs.copyFileSync(helperSource, helperTarget);
    const setupHelper = this.windowsSetupHelperSource();
    if (!fs.existsSync(setupHelper)) throw new Error('玄念全盘查找初始化组件缺失');
    const configPath = path.join(targetDirectory, 'XuanNianSearch.ini');
    const config = [
      '[Everything]',
      'run_as_admin=0',
      'show_tray_icon=0',
      'minimize_to_tray=0',
      'check_for_updates_on_startup=0',
      'allow_multiple_windows=0',
      'language=2052',
      '',
    ].join('\r\n');
    // Everything persists volume and journal preferences here on clean exit.
    // Replacing the entire file at every launch can force a fresh disk scan.
    if (!fs.existsSync(configPath)) {
      fs.writeFileSync(configPath, config, 'utf8');
    }
    this.windowsEngine = {
      directory: targetDirectory,
      everything: path.join(targetDirectory, 'Everything.exe'),
      es: path.join(targetDirectory, 'es.exe'),
      helper: helperTarget,
      setupHelper,
      config: configPath,
    };
    return this.windowsEngine;
  }

  finishHelperStartup(error) {
    if (this.helperStartTimer) clearTimeout(this.helperStartTimer);
    this.helperStartTimer = null;
    const resolve = this.helperStartResolve;
    const reject = this.helperStartReject;
    this.helperStartResolve = null;
    this.helperStartReject = null;
    if (error) reject?.(error);
    else resolve?.();
  }

  failHelperRequests(error, queriesOnly = false) {
    for (const [id, pending] of this.helperPending) {
      if (queriesOnly && pending.probe) continue;
      this.helperPending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  handleHelperExit(error = new Error('搜索助手已退出'), child = this.helperProcess) {
    if (child !== this.helperProcess) return;
    this.finishHelperStartup(error);
    this.failHelperRequests(error);
    this.helperProcess = null;
    this.helperStartPromise = null;
    this.helperStdoutBuffer = '';
  }

  handleHelperLine(line) {
    if (line === 'READY') {
      this.finishHelperStartup();
      return;
    }
    const fields = String(line || '').split('\t');
    if (fields.length < 3 || (fields[0] !== 'R' && fields[0] !== 'E')) return;
    const requestId = Number(fields[1]);
    const pending = this.helperPending.get(requestId);
    if (!pending) return;
    this.helperPending.delete(requestId);
    clearTimeout(pending.timer);
    let decoded = '';
    try {
      decoded = Buffer.from(fields[2], 'base64').toString('utf8');
    } catch {
      pending.reject(new Error('搜索助手返回了无效数据'));
      return;
    }
    if (fields[0] === 'E') {
      const error = new Error(decoded || '文件索引查询失败');
      if (decoded === 'INDEX_DISPATCH_TIMEOUT') error.code = 'INDEX_QUERY_TIMEOUT';
      pending.reject(error);
      return;
    }
    try {
      pending.resolve(JSON.parse(decoded));
    } catch {
      pending.reject(new Error('搜索助手返回了无效结果'));
    }
  }

  async startWindowsHelper(engine) {
    if (this.helperStartPromise) return this.helperStartPromise;
    const started = new Promise((resolve, reject) => {
      this.helperStartResolve = resolve;
      this.helperStartReject = reject;
      let child;
      try {
        child = spawn(engine.helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) {
        this.handleHelperExit(error);
        return;
      }
      this.helperProcess = child;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (this.helperProcess !== child) return;
        this.helperStdoutBuffer += chunk;
        const lines = this.helperStdoutBuffer.split(/\r?\n/);
        this.helperStdoutBuffer = lines.pop() || '';
        for (const line of lines) this.handleHelperLine(line);
      });
      child.stderr.on('data', () => {});
      child.stdin.on('error', (error) => this.handleHelperExit(error, child));
      child.on('error', (error) => this.handleHelperExit(error, child));
      child.on('close', () => this.handleHelperExit(undefined, child));
      this.helperStartTimer = setTimeout(() => {
        const error = new Error('搜索助手启动超时');
        try { child.kill(); } catch {}
        this.handleHelperExit(error, child);
      }, 3000);
    });
    if (this.helperProcess) this.helperStartPromise = started;
    return started;
  }

  cancelHelperQueries() {
    const error = new Error('搜索已取消');
    error.code = 'SEARCH_CANCELED';
    // A status probe is shared by all pending inputs during a cold start.
    this.failHelperRequests(error, true);
  }

  stopWindowsHelper() {
    const child = this.helperProcess;
    if (!child) return;
    try { child.stdin.write('EXIT\n'); } catch {}
    setTimeout(() => {
      if (child.exitCode == null && !child.killed) {
        try { child.kill(); } catch {}
      }
    }, 300).unref?.();
  }

  async queryWindowsHelper(engine, instance, query, options, generation) {
    const probe = generation === undefined;
    await this.startWindowsHelper(engine);
    if (this.closed || (!probe && generation !== this.queryGeneration)) {
      const error = new Error('搜索已取消');
      error.code = 'SEARCH_CANCELED';
      throw error;
    }
    const child = this.helperProcess;
    if (!child?.stdin?.writable) throw new Error('搜索助手不可用');
    this.helperRequestId = (this.helperRequestId + 1) >>> 0;
    if (!this.helperRequestId) this.helperRequestId = 1;
    const requestId = this.helperRequestId;
    const encode = (value) => Buffer.from(String(value || ''), 'utf8').toString('base64');
    const fields = this.lastWindowsStatus?.indexedFields;
    const command = (probe ? ['P', requestId, encode(instance)] : [
      options.catalog ? 'W' : 'Q', requestId, encode(instance), encode(query), options.type,
      options.sort, options.direction, options.limit, fields?.size === false ? '0' : '1',
      fields?.modified === false ? '0' : '1',
    ]).join('\t');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.helperPending.delete(requestId);
        const error = new Error('文件索引查询超时');
        error.code = 'INDEX_QUERY_TIMEOUT';
        reject(error);
        this.stopWindowsHelper();
        this.handleHelperExit(error, child);
      }, probe ? 2000 : 8000);
      this.helperPending.set(requestId, { resolve, reject, timer, probe });
      child.stdin.write(`${command}\n`, (error) => {
        if (!error) return;
        const pending = this.helperPending.get(requestId);
        if (!pending) return;
        this.helperPending.delete(requestId);
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  windowsArgs(instance, args = []) {
    return instance ? ['-instance', instance, ...args] : args;
  }

  async windowsResultCount(engine, instance) {
    const result = await runCapture(engine.es, this.windowsArgs(instance, [
      '-timeout', '350', '-n', '1', '-get-result-count',
    ]), { timeout: 3500 });
    if (result.code !== 0) return { connected: false, count: 0, code: result.code, timedOut: !!result.timedOut };
    const count = Number(String(result.stdout || '').replace(/[^0-9]/g, ''));
    return { connected: true, count: Number.isFinite(count) ? count : 0, code: 0 };
  }

  async windowsIndexStatus(engine, instance) {
    if (engine.helper) {
      try {
        const probe = await this.queryWindowsHelper(engine, instance);
        if (typeof probe?.loaded === 'boolean') {
          this.catalogSupported = probe.catalog === true;
          return { connected: probe.connected, loaded: probe.loaded, timedOut: probe.timedOut,
            indexedFields: { size: probe.size, modified: probe.modified } };
        }
      } catch (error) {
        if (this.closed || error.code === 'INDEX_QUERY_TIMEOUT') return { connected: false, timedOut: true };
        // The CLI can still work when the native helper is unavailable.
      }
    }
    const result = await this.windowsResultCount(engine, instance);
    return { ...result, loaded: result.connected && result.count > 0 };
  }

  async isManagedServiceInstalled() {
    return new Promise((resolve) => {
      execFile('sc.exe', ['query', EVERYTHING_SERVICE_NAME], { windowsHide: true, timeout: 2500 }, (error) => {
        resolve(!error);
      });
    });
  }

  startManagedClient(engine) {
    if (this.closed || this.managedClient) return;
    try {
      const child = spawn(engine.everything, [
        '-instance', EVERYTHING_INSTANCE,
        '-config', engine.config,
        '-startup',
      ], { detached: true, windowsHide: true, stdio: 'ignore' });
      this.managedClient = child;
      const disconnected = () => {
        if (this.managedClient !== child) return;
        this.managedClient = null;
        if (this.activeWindowsInstance === EVERYTHING_INSTANCE) this.lastWindowsStatus = null;
        if (!this.closed) this.log('file search client exited');
      };
      child.once('error', disconnected);
      child.once('exit', disconnected);
      child.unref();
    } catch (error) {
      this.log('file search client could not start: ' + (error.code || 'unknown'));
    }
  }

  async getWindowsStatus(options = {}) {
    const now = Date.now();
    const freshness = this.lastWindowsStatus?.partial ? 4000 : this.lastWindowsStatus?.ready ? 30000 : 1200;
    if (!options.force && this.lastWindowsStatus && now - this.lastWindowsStatusAt < freshness) return this.lastWindowsStatus;
    if (!this.windowsStatusFlight) {
      this.windowsStatusFlight = this.probeWindowsStatus().finally(() => { this.windowsStatusFlight = null; });
    }
    return this.windowsStatusFlight;
  }

  async probeWindowsStatus() {
    let engine;
    try {
      engine = this.ensureWindowsEngineFiles();
    } catch (error) {
      return { platform: 'win32', engine: 'everything', status: 'error', ready: false, message: error.message };
    }

    let loadingExternal = false, externalBusy = false;
    if (this.activeWindowsInstance !== EVERYTHING_INSTANCE) {
      const existing = await this.windowsIndexStatus(engine, '');
      loadingExternal = existing.connected && !existing.loaded;
      externalBusy = existing.timedOut;
      if (existing.loaded) {
        this.connectionFailures = 0;
        this.activeWindowsInstance = '';
        this.lastWindowsStatus = {
          platform: 'win32', engine: 'everything', status: 'ready', ready: true,
          managed: false, indexedItems: existing.count, indexedFields: existing.indexedFields, message: '已连接本机文件索引',
        };
        this.lastWindowsStatusAt = Date.now();
        return this.lastWindowsStatus;
      }
    }

    // A live per-user client can answer directly. Only ask the service
    // manager about installation if that client is actually missing.
    let managed = await this.windowsIndexStatus(engine, EVERYTHING_INSTANCE);
    if (!managed.loaded && this.catalogSupported && (managed.timedOut || (externalBusy && !managed.connected))) {
      return this.catalogStatus();
    }
    if (loadingExternal && !managed.connected) {
      // A user's separate Everything instance may need time to read its DB
      // after login. Do not offer installation or start a second client then.
      this.activeWindowsInstance = '';
      this.lastWindowsStatusAt = Date.now();
      this.lastWindowsStatus = { platform: 'win32', engine: 'everything', status: 'indexing', ready: false,
        managed: false, message: '正在加载本机索引，完成后将自动继续搜索。' };
      return this.lastWindowsStatus;
    }
    if (!managed.connected && !managed.timedOut && !(await this.isManagedServiceInstalled())) {
      this.lastWindowsStatus = {
        platform: 'win32', engine: 'everything', status: 'needs-initialization', ready: false,
        managed: true, indexedItems: 0, message: '首次使用需要初始化极速文件索引',
      };
      this.lastWindowsStatusAt = Date.now();
      return this.lastWindowsStatus;
    }

    this.activeWindowsInstance = EVERYTHING_INSTANCE;
    // A registered service alone does not accept queries. The per-user IPC
    // client can disappear while the desktop app and service are still alive.
    if (!managed.connected && !managed.timedOut && !this.managedClient && !this.closed) {
      this.startManagedClient(engine);
      await new Promise((resolve) => setTimeout(resolve, 250));
      managed = await this.windowsIndexStatus(engine, EVERYTHING_INSTANCE);
    }
    // A large index can take minutes to load. A live client with a slow
    // query is different from a client that repeatedly fails to start.
    this.connectionFailures = managed.connected || managed.timedOut || this.managedClient ? 0 : this.connectionFailures + 1;
    if (this.connectionFailures >= 3) {
      this.connectionFailures = 0;
      this.lastWindowsStatus = null;
      return { platform: 'win32', engine: 'everything', status: 'error', ready: false, managed: true,
        message: '文件索引进程未能启动。请检查玄念搜索组件是否可用，然后重试。' };
    }
    this.lastWindowsStatus = managed.loaded
      ? {
          platform: 'win32', engine: 'everything', status: 'ready', ready: true,
          managed: true, indexedItems: managed.count, indexedFields: managed.indexedFields, message: '全盘索引已就绪',
        }
      : {
          platform: 'win32', engine: 'everything', status: 'indexing', ready: false,
          managed: true, indexedItems: managed.count, message: '正在加载本机索引，完成后将自动继续搜索。',
        };
    this.lastWindowsStatusAt = Date.now();
    return this.lastWindowsStatus;
  }

  async getStatus(options = {}) {
    if (this.platform === 'win32') return this.getWindowsStatus(options);
    if (this.platform === 'darwin') {
      return fs.existsSync('/usr/bin/mdfind')
        ? { platform: 'darwin', engine: 'spotlight', status: 'ready', ready: true, managed: false, message: 'Spotlight 索引已就绪' }
        : { platform: 'darwin', engine: 'spotlight', status: 'error', ready: false, managed: false, message: '系统 Spotlight 搜索不可用' };
    }
    return { platform: this.platform, engine: 'none', status: 'unsupported', ready: false, message: '当前系统暂不支持全盘查找' };
  }

  async initialize() {
    if (this.platform !== 'win32') return this.getStatus({ force: true });
    const engine = this.ensureWindowsEngineFiles();
    const existing = await this.getWindowsStatus({ force: true });
    if (existing.ready || existing.status === 'indexing') return existing;

    const installCode = await new Promise((resolve) => {
      let settled = false;
      let timer;
      const finish = (code = null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(code);
      };
      try {
        const script = buildWindowsServiceInstallScript(engine.setupHelper, engine.everything);
        const encoded = Buffer.from(script, 'utf16le').toString('base64');
        const child = spawn('powershell.exe', [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded,
        ], { windowsHide: true, stdio: 'ignore' });
        child.on('error', () => finish(-1));
        child.on('close', (code) => finish(Number(code ?? -1)));
        timer = setTimeout(() => finish(null), 30000);
      } catch {
        finish(-1);
      }
    });

    if (installCode !== 0 && !(await this.isManagedServiceInstalled())) {
      this.lastWindowsStatus = null;
      return this.getWindowsStatus({ force: true });
    }

    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (await this.isManagedServiceInstalled()) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    this.lastWindowsStatus = null;
    return this.getWindowsStatus({ force: true });
  }

  async prewarm() {
    if (this.platform !== 'win32') return this.getStatus();
    const status = await this.getWindowsStatus();
    if (status.ready && !this.closed) {
      const engine = this.ensureWindowsEngineFiles();
      await this.startWindowsHelper(engine);
    }
    return status;
  }

  cancel() {
    this.queryGeneration += 1;
    this.cancelHelperQueries();
    if (this.activeQuery) {
      try { this.activeQuery.kill(); } catch {}
      this.activeQuery = null;
    }
    return true;
  }

  catalogStatus() {
    this.lastWindowsStatusAt = Date.now();
    this.lastWindowsStatus = {
      platform: 'win32', engine: 'windows-search', status: 'ready', ready: true, partial: true,
      message: '全盘索引暂未响应，正在使用 Windows 文件名索引，仅覆盖部分目录。',
    };
    return this.lastWindowsStatus;
  }

  async searchCatalog(engine, query, options, generation, canceled) {
    const status = this.catalogStatus();
    try {
      const response = await this.queryWindowsHelper(engine, '', query, { ...options, catalog: true }, generation);
      if (generation !== this.queryGeneration) return canceled();
      const rows = response.results.filter(item => matchesResultType(item, options.type))
        .sort((a, b) => compareResults(a, b, options.sort, options.direction));
      return { ...status, query, results: rows.slice(0, options.limit).map(addFileType),
        truncated: !!response.truncated || rows.length > options.limit, elapsedMs: response.elapsedMs };
    } catch {
      if (generation !== this.queryGeneration) return canceled();
      return { ...status, query, status: 'error', ready: false, results: [], truncated: false, elapsedMs: 0,
        message: '全盘和 Windows 索引暂未响应。将自动重试全盘搜索。' };
    }
  }

  async searchWindows(query, options, generation, retried = false) {
    const startedAt = Date.now();
    const canceled = () => ({ platform: 'win32', engine: 'everything', status: 'canceled', ready: true,
      query, results: [], truncated: false, elapsedMs: Date.now() - startedAt });
    const status = this.lastWindowsStatus?.ready
      ? await this.getWindowsStatus()
      : await this.getWindowsStatus({ force: true });
    if (generation !== this.queryGeneration) return canceled();
    if (!status.ready) return { ...status, query, results: [], truncated: false, elapsedMs: 0 };
    const engine = this.windowsEngine || this.ensureWindowsEngineFiles();
    const instance = this.activeWindowsInstance ?? EVERYTHING_INSTANCE;
    if (status.partial) return this.searchCatalog(engine, query, options, generation, canceled);
    try {
      const payload = await this.queryWindowsHelper(engine, instance, query, options, generation);
      if (generation !== this.queryGeneration) {
        return { platform: 'win32', engine: 'everything', status: 'canceled', ready: true, query, results: [], truncated: false, elapsedMs: Date.now() - startedAt };
      }
      this.lastWindowsStatusAt = Date.now();
      const results = Array.isArray(payload.results) ? payload.results.slice(0, options.limit).map(addFileType) : [];
      return {
        platform: 'win32', engine: 'everything', status: 'ready', ready: true, query, results,
        truncated: Number(payload.total || 0) > results.length,
        elapsedMs: Number(payload.elapsedMs || 0),
      };
    } catch (error) {
      if (generation !== this.queryGeneration) return canceled();
      // Both transports use the same index. Reissuing a timed-out query via
      // es and probing/retrying it again used to block newer input for seconds.
      if (error.code === 'INDEX_QUERY_TIMEOUT') {
        if (this.catalogSupported) return this.searchCatalog(engine, query, options, generation, canceled);
        this.lastWindowsStatus = null;
        return { platform: 'win32', engine: 'everything', status: 'error', ready: false, query, results: [],
          truncated: false, elapsedMs: Date.now() - startedAt, message: '文件索引响应超时，请稍后重试或缩小搜索范围' };
      }
      if (error.code === 'ENOENT') this.windowsEngine = null;
      if (!retried && error.message === '文件索引进程未运行') {
        this.lastWindowsStatus = null;
        this.activeWindowsInstance = null;
        return this.searchWindows(query, options, generation, true);
      }
    }
    const sortNames = { name: 'name', path: 'path', size: 'size', modified: 'date-modified' };
    const args = this.windowsArgs(instance, [
      '-timeout', '5000',
      '-n', String(options.limit),
      '-name', '-path-column', '-size', '-dm',
      '-date-format', '1', '-size-format', '1', '-no-digit-grouping',
      '-sort', `${sortNames[options.sort]}-${options.direction === 'desc' ? 'descending' : 'ascending'}`,
    ]);
    if (options.type === 'file') args.push('/a-d');
    if (options.type === 'folder') args.push('/ad');
    const fileTypeSearchTerm = fileSearchTermForType(options.type);
    // es treats a single quoted "ext:... keyword" argument as a literal.
    if (fileTypeSearchTerm) args.push(fileTypeSearchTerm);
    args.push(/^[-/]/.test(query) ? `<${query}>` : query);
    const result = await captureEverythingCsv(engine.es, args, {
      timeout: 8000, canceled: () => generation !== this.queryGeneration,
      onChild: (child) => { this.activeQuery = child; },
    });
    if (generation !== this.queryGeneration) {
      return { platform: 'win32', engine: 'everything', status: 'canceled', ready: true, query, results: [], truncated: false, elapsedMs: Date.now() - startedAt };
    }
    this.activeQuery = null;
    if (result.code !== 0 && result.code !== 9) {
      this.lastWindowsStatus = null;
      this.activeWindowsInstance = null;
      if (!retried && result.code === 8 && !result.timedOut) {
        return this.searchWindows(query, options, generation, true);
      }
      return {
        platform: 'win32', engine: 'everything', status: 'error', ready: false, query, results: [], truncated: false,
        elapsedMs: Date.now() - startedAt,
        message: result.timedOut ? '搜索超时，请缩小关键词范围' : '文件索引暂时不可用，请稍后重试',
      };
    }
    this.lastWindowsStatusAt = Date.now();
    const results = parseEverythingCsv(result.stdout, options.type).slice(0, options.limit);
    return {
      platform: 'win32', engine: 'everything', status: 'ready', ready: true, query, results,
      truncated: results.length >= options.limit, elapsedMs: Date.now() - startedAt,
    };
  }

  async collectSpotlightPaths(query, limit, generation) {
    return new Promise((resolve) => {
      const paths = [];
      let buffer = '';
      let child;
      let settled = false;
      let timer;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (this.activeQuery === child) this.activeQuery = null;
        resolve(paths);
      };
      try {
        child = spawn('/usr/bin/mdfind', ['-0', '-name', query], { stdio: ['ignore', 'pipe', 'pipe'] });
        this.activeQuery = child;
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          buffer += chunk;
          const parts = buffer.split('\0');
          buffer = parts.pop() || '';
          for (const item of parts) {
            if (item && paths.length < limit * 4) paths.push(item);
          }
          if (paths.length >= limit * 4 || generation !== this.queryGeneration) {
            try { child.kill(); } catch {}
          }
        });
        child.on('error', finish);
        child.on('close', finish);
      } catch {
        finish();
      }
      timer = setTimeout(() => {
        try { child?.kill(); } catch {}
        finish();
      }, 8000);
    });
  }

  async searchMac(query, options) {
    const startedAt = Date.now();
    const generation = ++this.queryGeneration;
    if (this.activeQuery) {
      try { this.activeQuery.kill(); } catch {}
    }
    const fileTypeFilter = ['document', 'image', 'video', 'audio'].includes(options.type);
    const candidateMultiplier = fileTypeFilter ? 12 : 4;
    const candidates = await this.collectSpotlightPaths(query, options.limit * (candidateMultiplier / 4), generation);
    if (generation !== this.queryGeneration) {
      return { platform: 'darwin', engine: 'spotlight', status: 'canceled', ready: true, query, results: [], truncated: false, elapsedMs: Date.now() - startedAt };
    }
    const normalized = await mapWithConcurrency(candidates, 32, async (filePath) => {
      if (generation !== this.queryGeneration) return null;
      if (fileTypeFilter && fileTypeForPath(filePath) !== options.type) return null;
      try {
        const stat = await fs.promises.lstat(filePath);
        if (generation !== this.queryGeneration) return null;
        const kind = stat.isDirectory() ? 'folder' : 'file';
        const item = {
          path: filePath,
          name: path.basename(filePath) || filePath,
          directory: path.dirname(filePath),
          kind,
          size: stat.isFile() ? stat.size : null,
          modifiedAt: Number(stat.mtimeMs || 0) || null,
        };
        if (!matchesResultType(item, options.type)) return null;
        return addFileType(item);
      } catch {
        return null;
      }
    });
    if (generation !== this.queryGeneration) {
      return { platform: 'darwin', engine: 'spotlight', status: 'canceled', ready: true, query, results: [], truncated: false, elapsedMs: Date.now() - startedAt };
    }
    const results = normalized.filter(Boolean).sort((a, b) => compareResults(a, b, options.sort, options.direction)).slice(0, options.limit);
    return {
      platform: 'darwin', engine: 'spotlight', status: 'ready', ready: true, query, results,
      truncated: candidates.length >= options.limit * candidateMultiplier || results.length >= options.limit,
      elapsedMs: Date.now() - startedAt,
    };
  }

  async search(rawQuery, rawOptions = {}) {
    const query = normalizeQuery(rawQuery);
    const options = normalizeOptions(rawOptions);
    if (!query) {
      this.cancel();
      return { platform: this.platform, engine: this.platform === 'darwin' ? 'spotlight' : 'everything', status: 'idle', ready: true, query: '', results: [], truncated: false, elapsedMs: 0 };
    }
    if (this.platform === 'win32') {
      // Invalidate older requests before awaiting startup, even on a cold index.
      this.cancel();
      return this.searchWindows(query, options, this.queryGeneration);
    }
    if (this.platform === 'darwin') return this.searchMac(query, options);
    return { platform: this.platform, engine: 'none', status: 'unsupported', ready: false, query, results: [], truncated: false, elapsedMs: 0, message: '当前系统暂不支持全盘查找' };
  }

  shutdown() {
    this.closed = true;
    this.cancel();
    this.stopWindowsHelper();
    if (this.platform !== 'win32' || !this.managedClient) return;
    try {
      const engine = this.ensureWindowsEngineFiles();
      const child = spawn(engine.everything, ['-instance', EVERYTHING_INSTANCE, '-exit'], {
        detached: true, windowsHide: true, stdio: 'ignore',
      });
      child.unref();
    } catch {}
    this.managedClient = null;
  }
}

module.exports = {
  FileSearchService,
  parseDelimited,
  parseEverythingCsv,
  normalizeQuery,
  normalizeOptions,
  fileTypeForPath,
  matchesResultType,
  fileSearchTermForType,
  buildWindowsServiceInstallScript,
  compareResults,
  constants: {
    EVERYTHING_INSTANCE,
    EVERYTHING_SERVICE_NAME,
    MAX_QUERY_LENGTH,
    MAX_RESULTS,
    DEFAULT_RESULTS,
  },
};
