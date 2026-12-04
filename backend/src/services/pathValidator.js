const fs = require('fs');
const os = require('os');
const path = require('path');

const BLOCKED_WINDOWS_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
  'c:\\system volume information',
  'c:\\$recycle.bin',
  'c:\\recovery'
];

function realpathNative(targetPath) {
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(targetPath)
    : fs.realpathSync(targetPath);
}

function normalizeForCompare(targetPath) {
  let norm = path.resolve(targetPath).replace(/\//g, '\\').toLowerCase();
  if (norm.length > 3 && norm.endsWith('\\')) {
    norm = norm.slice(0, -1);
  }
  return norm;
}

function isProtectedSystemPath(targetPath, checkUserIsolation = false) {
  if (!targetPath || typeof targetPath !== 'string') return true;
  const norm = normalizeForCompare(targetPath);

  // Block bare drive roots like "C:\" or "D:\"
  if (/^[a-z]:\\?$/.test(norm)) {
    return true;
  }

  if (norm === 'c:\\users') {
    return true;
  }

  if (checkUserIsolation && norm.startsWith('c:\\users\\')) {
    const homeReal = fs.existsSync(os.homedir()) ? realpathNative(os.homedir()) : os.homedir();
    const homeNorm = normalizeForCompare(homeReal);
    if (norm !== homeNorm && !norm.startsWith(`${homeNorm}\\`)) {
      return true;
    }
  }

  return BLOCKED_WINDOWS_PREFIXES.some(
    (prefix) => norm === prefix || norm.startsWith(`${prefix}\\`)
  );
}

function isSameOrNestedPath(pathA, pathB) {
  const a = normalizeForCompare(pathA);
  const b = normalizeForCompare(pathB);
  if (a === b) return true;
  if (b.startsWith(`${a}\\`)) return true;
  if (a.startsWith(`${b}\\`)) return true;
  return false;
}

function validateDirectory(inputPath, label) {
  if (!inputPath || typeof inputPath !== 'string' || !inputPath.trim()) {
    return { ok: false, error: `${label} path is required.` };
  }

  const trimmed = inputPath.trim();
  const resolved = path.resolve(trimmed);

  if (isProtectedSystemPath(resolved)) {
    return {
      ok: false,
      error: `Access denied: ${label} cannot point to a drive root or protected system folder.`
    };
  }

  let canonical;
  try {
    canonical = realpathNative(resolved);
  } catch {
    return {
      ok: false,
      error: `${label} directory does not exist: ${resolved}`
    };
  }

  if (isProtectedSystemPath(canonical, true)) {
    return {
      ok: false,
      error: `Access denied: ${label} resolves to a protected system folder.`
    };
  }

  let stat;
  try {
    stat = fs.statSync(canonical);
  } catch {
    return {
      ok: false,
      error: `Cannot read ${label} metadata: ${canonical}`
    };
  }

  if (!stat.isDirectory()) {
    return {
      ok: false,
      error: `${label} must be a directory, not a file: ${canonical}`
    };
  }

  return { ok: true, canonicalPath: canonical };
}

function validateSyncPair(srcPath, dstPath) {
  const srcCheck = validateDirectory(srcPath, 'Source');
  if (!srcCheck.ok) return srcCheck;

  const dstCheck = validateDirectory(dstPath, 'Destination');
  if (!dstCheck.ok) return dstCheck;

  if (isSameOrNestedPath(srcCheck.canonicalPath, dstCheck.canonicalPath)) {
    return {
      ok: false,
      error: 'Source and Destination cannot be the same folder or nested inside one another.'
    };
  }

  return {
    ok: true,
    srcCanonical: srcCheck.canonicalPath,
    dstCanonical: dstCheck.canonicalPath
  };
}

function getSafeBrowseShortcuts() {
  const home = os.homedir();
  const candidates = [
    { name: 'User Home', path: home },
    { name: 'Desktop', path: path.join(home, 'Desktop') },
    { name: 'Documents', path: path.join(home, 'Documents') },
    { name: 'OneDrive Desktop', path: path.join(home, 'OneDrive', 'Desktop') }
  ];

  const seen = new Set();
  const shortcuts = [];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c.path) && fs.statSync(c.path).isDirectory()) {
        const real = realpathNative(c.path);
        const key = normalizeForCompare(real);
        if (!seen.has(key) && !isProtectedSystemPath(real)) {
          seen.add(key);
          shortcuts.push({ name: c.name, path: real });
        }
      }
    } catch {
      // Ignore unavailable shortcut
    }
  }
  return shortcuts;
}

function listSafeDirectory(requestedPath) {
  const target = requestedPath && requestedPath.trim()
    ? requestedPath.trim()
    : os.homedir();

  const check = validateDirectory(target, 'Browse');
  if (!check.ok) {
    return check;
  }

  const currentPath = check.canonicalPath;
  const parentCandidate = path.dirname(currentPath);
  const canGoUp = parentCandidate !== currentPath && !isProtectedSystemPath(parentCandidate);

  let entries = [];
  try {
    const dirents = fs.readdirSync(currentPath, { withFileTypes: true });
    entries = dirents
      .filter((d) => d.isDirectory())
      .map((d) => {
        const full = path.join(currentPath, d.name);
        return { name: d.name, path: full };
      })
      .filter((d) => !isProtectedSystemPath(d.path) && !d.name.startsWith('$'))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    return {
      ok: false,
      error: `Unable to read folder contents: ${err.message}`
    };
  }

  return {
    ok: true,
    currentPath,
    parentPath: canGoUp ? parentCandidate : null,
    shortcuts: getSafeBrowseShortcuts(),
    directories: entries
  };
}

function createSafeDirectory(parentPath, folderName) {
  const parentCheck = validateDirectory(parentPath, 'Parent');
  if (!parentCheck.ok) return parentCheck;

  if (!folderName || typeof folderName !== 'string') {
    return { ok: false, error: 'Folder name is required.' };
  }

  const cleanName = folderName.trim();
  if (!cleanName || /[\\/:*?"<>|]/.test(cleanName) || cleanName === '.' || cleanName === '..') {
    return { ok: false, error: 'Invalid folder name.' };
  }

  const target = path.join(parentCheck.canonicalPath, cleanName);
  if (isProtectedSystemPath(target)) {
    return { ok: false, error: 'Access denied for target path.' };
  }

  try {
    fs.mkdirSync(target, { recursive: false });
    return { ok: true, createdPath: realpathNative(target) };
  } catch (err) {
    return { ok: false, error: `Could not create folder: ${err.message}` };
  }
}

module.exports = {
  isProtectedSystemPath,
  isSameOrNestedPath,
  validateDirectory,
  validateSyncPair,
  listSafeDirectory,
  createSafeDirectory
};
