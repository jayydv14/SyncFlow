const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '../../data');
const LOG_FILE = path.join(DATA_DIR, 'activity-logs.json');
const MAX_LOGS = 200;

function ensureLogFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, '[]', 'utf8');
  }
}

function readAllLogs() {
  ensureLogFile();
  try {
    const raw = fs.readFileSync(LOG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLog(entry) {
  const logs = readAllLogs();
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry
  };
  logs.unshift(record);
  if (logs.length > MAX_LOGS) {
    logs.length = MAX_LOGS;
  }
  ensureLogFile();
  fs.writeFileSync(LOG_FILE, JSON.stringify(logs, null, 2), 'utf8');
  return record;
}

function getLogs(limit = 50) {
  const logs = readAllLogs();
  const count = Math.max(1, Math.min(Number(limit) || 50, MAX_LOGS));
  return logs.slice(0, count);
}

function clearLogs() {
  ensureLogFile();
  fs.writeFileSync(LOG_FILE, '[]', 'utf8');
}

module.exports = {
  appendLog,
  getLogs,
  clearLogs
};
