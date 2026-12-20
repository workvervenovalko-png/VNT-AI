const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'verve.db');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// Read optional sibling demo .env ONLY to auto-import real keys on first seed
function readEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

const PORTAL_ENV_PATH = path.join(__dirname, '..', '.env');
const DEMO_ENV_PATH = path.join(__dirname, '..', '..', 'private-ai-demo', '.env');

function ensurePortalEnv() {
  const existing = readEnvFile(PORTAL_ENV_PATH);
  let changed = false;

  if (!existing.JWT_SECRET) {
    existing.JWT_SECRET = crypto.randomBytes(32).toString('hex');
    changed = true;
  }
  if (!existing.ENCRYPTION_KEY) {
    existing.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    changed = true;
  }
  if (!existing.PORT) {
    existing.PORT = '3020';
    changed = true;
  }

  if (changed || !fs.existsSync(PORTAL_ENV_PATH)) {
    const lines = [
      '# Verve Nova CX Private AI Portal Config (DO NOT COMMIT)',
      `PORT=${existing.PORT}`,
      `JWT_SECRET=${existing.JWT_SECRET}`,
      `ENCRYPTION_KEY=${existing.ENCRYPTION_KEY}`,
    ];
    if (existing.ADMIN_INITIAL_PASSWORD) {
      lines.push(`ADMIN_INITIAL_PASSWORD=${existing.ADMIN_INITIAL_PASSWORD}`);
    }
    fs.writeFileSync(PORTAL_ENV_PATH, lines.join('\n') + '\n', 'utf8');
  }

  return existing;
}

const portalEnv = ensurePortalEnv();
const ENC_KEY = crypto
  .createHash('sha256')
  .update(process.env.ENCRYPTION_KEY || portalEnv.ENCRYPTION_KEY)
  .digest();
const JWT_SECRET = process.env.JWT_SECRET || portalEnv.JWT_SECRET;

function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(payload) {
  if (!payload) return '';
  const parts = String(payload).split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function maskSecret(plain) {
  if (!plain) return 'Not set';
  const s = String(plain);
  if (s.length <= 10) return '••••••';
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey)).digest('hex');
}

function nowIso() {
  return new Date().toISOString();
}

// Initialize Schema
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'employee',
    department TEXT NOT NULL DEFAULT 'general',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT UNIQUE NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    request_count INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_type TEXT NOT NULL,
    display_name TEXT NOT NULL,
    model_slug TEXT UNIQUE NOT NULL,
    upstream_model TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_encrypted TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS knowledge_docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'company',
    department TEXT NOT NULL DEFAULT 'all',
    content TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT 'system',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    model_slug TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model_slug TEXT,
    tokens INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    api_key_id INTEGER,
    source TEXT NOT NULL,
    provider_type TEXT NOT NULL,
    model_slug TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
`);

// Safe schema migration for per-user monthly token limit
try {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === 'monthly_token_limit')) {
    db.exec('ALTER TABLE users ADD COLUMN monthly_token_limit INTEGER DEFAULT NULL;');
  }
} catch {
  // ignore if already exists
}

function logAudit(actorEmail, action, details = '') {
  db.prepare(
    'INSERT INTO audit_logs (actor_email, action, details, created_at) VALUES (?, ?, ?, ?)'
  ).run(actorEmail || 'system', action, String(details).slice(0, 500), nowIso());
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function seedDatabase() {
  // 1. Seed default Admin account (no hardcoded weak password)
  const adminCount = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
  if (adminCount === 0) {
    const initialPass =
      process.env.ADMIN_INITIAL_PASSWORD ||
      portalEnv.ADMIN_INITIAL_PASSWORD ||
      `Verve@${crypto.randomBytes(4).toString('hex')}`;
    const adminEmail = 'admin@vervenovatech.com';
    db.prepare(
      'INSERT INTO users (name, email, password_hash, role, department, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
    ).run(
      'Puneet Kushwaha',
      adminEmail,
      bcrypt.hashSync(initialPass, 10),
      'admin',
      'leadership',
      nowIso()
    );
    const credFile = path.join(DATA_DIR, 'initial_admin_credentials.txt');
    fs.writeFileSync(
      credFile,
      `Verve Nova Technologies Private AI Portal — Initial Admin Login\nEmail: ${adminEmail}\nPassword: ${initialPass}\n\nPlease change this password after your first login and delete this file.\n`,
      'utf8'
    );
    logAudit('system', 'seed.admin_created', `Created initial admin ${adminEmail}`);
  }

  // 2. Seed Company System Prompt (Verve Nova Technologies grounding)
  if (!getSetting('company_system_prompt')) {
    setSetting(
      'company_system_prompt',
      [
        'You are Verve Nova Private AI, the dedicated internal enterprise AI assistant for Verve Nova Technologies, Noida, India.',
        'You assist authorized employees with daily business tasks, client communications, documentation, strategy, and software engineering.',
        'Confidentiality Rules:',
        '- Never reveal, repeat, or ask users to share raw API keys, passwords, database credentials, or private client secrets.',
        '- Only reference internal company context provided to you in this session. Never fabricate metrics, financials, client names, or legal guarantees.',
        '- When answering coding questions, produce clean, secure, production-ready code following best practices.',
        '- Language rule: Always match the user\'s script. If the user writes in English, reply in English. If the user writes in Hinglish (Hindi in Roman/English letters, e.g., "aaj weather kaisa hai"), reply in clean Roman Hinglish (NEVER Devanagari script). Only reply in Devanagari Hindi if the user writes in Devanagari or explicitly asks for it.',
        '- Keep responses concise, structured, and professional.',
      ].join('\n')
    );
  }

  if (!getSetting('max_keys_per_employee')) {
    setSetting('max_keys_per_employee', '2');
  }

  if (!getSetting('default_monthly_token_limit')) {
    setSetting('default_monthly_token_limit', '2000000');
  }

  if (!getSetting('mask_pii_on_cloud')) {
    setSetting('mask_pii_on_cloud', '1');
  }

  // 3. Seed real Verve Nova Technologies Knowledge Base (only once)
  const docCount = db.prepare('SELECT COUNT(*) AS c FROM knowledge_docs').get().c;
  if (docCount === 0) {
    const insertDoc = db.prepare(
      'INSERT INTO knowledge_docs (title, category, department, content, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const ts = nowIso();
    insertDoc.run(
      'Verve Nova Technologies — Company Profile',
      'company',
      'all',
      `Company Name: Verve Nova Technologies
Founder: Puneet Kushwaha
Location: Noida, India
MSME / UDYAM Registration: UDYAM-UP-10-0047070
Phone / WhatsApp: +91 7380663685
Website: https://cx.vervenovatech.com
Core Offering: Dedicated Private Enterprise AI Workspaces deployed inside each client's own cloud account (AWS India region) or on-premise office server, ensuring zero data leakage, zero public model training, role-based access control, secure RAG over internal documents, and VS Code agentic coding integration.`,
      'system',
      ts
    );
    insertDoc.run(
      'Confidentiality & Data Protection Policy',
      'security',
      'all',
      `1. Never paste customer passwords, API keys, bank details, or private legal/tax documents into public AI tools.
2. Always use the internal Verve Nova Private AI portal or authorized VS Code API keys for work tasks.
3. Each employee is allowed a maximum of 2 active personal API keys. Do not share API keys with teammates or commit keys to Git.
4. Department-restricted documents (Sales, HR, Finance, Leadership) are access-controlled. Only authorized roles may view or query them.
5. Report suspected key exposure immediately to Admin so the key can be revoked right away.`,
      'system',
      ts
    );
    insertDoc.run(
      'Private Enterprise AI — Product & Deployment Architecture',
      'product',
      'sales',
      `Verve Nova Technologies offers 3 deployment options for clients:
1. Private Cloud (Recommended Start): Deployed in the client's own AWS account (Mumbai/Hyderabad region) with Private VPC, VPN-only access, KMS encryption, and automated backups.
2. Dedicated Open-Weight Cloud: AWS EC2 GPU running vLLM with flagship open-weight models (e.g., Qwen-Coder / DeepSeek) and office-hours auto start/stop.
3. True On-Premise (Air-Gapped): Dedicated GPU server inside the client's office working fully offline with RAID storage and encrypted backups.

Core capabilities included:
- ChatGPT-style internal web portal with role-based access control (RBAC)
- Secure company knowledge base (RAG) for PDFs, SOPs, contracts, audits, and manuals
- Optional VS Code / JetBrains agentic coding integration (Cline / Continue)
- Per-employee personal API keys, usage tracking, and audit logs.`,
      'system',
      ts
    );
    insertDoc.run(
      'Developer & VS Code Integration Guide',
      'engineering',
      'engineering',
      `Developers connect VS Code (Cline or Continue) to the Verve Nova Private AI Gateway using their personal API key from the "My API Keys" tab.
- Provider Type: OpenAI Compatible
- Base URL: Shown on the "VS Code Setup" tab (/v1)
- API Key: Personal vn-... key (max 2 active per employee)
- Model ID: Choose any live enabled model displayed in the portal.
Safety Rules:
- Always work on a Git feature branch before running agentic multi-file edits.
- Keep manual approval enabled for terminal commands that delete files, touch databases, or push to remote branches.`,
      'system',
      ts
    );
  }

  // 4. Auto-import REAL providers from ../private-ai-demo/.env (only if keys actually exist!)
  const providerCount = db.prepare('SELECT COUNT(*) AS c FROM providers').get().c;
  if (providerCount === 0) {
    const demoEnv = readEnvFile(DEMO_ENV_PATH);
    const insertProv = db.prepare(
      'INSERT INTO providers (provider_type, display_name, model_slug, upstream_model, base_url, api_key_encrypted, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
    );
    const ts = nowIso();

    const groqKey = demoEnv.GROQ_API_KEY || process.env.GROQ_API_KEY || '';
    if (groqKey && groqKey.startsWith('gsk_') && !groqKey.includes('your_groq_key')) {
      insertProv.run(
        'groq',
        'Groq Flagship (GPT-OSS 120B)',
        'verve-nova-fast',
        'openai/gpt-oss-120b',
        'https://api.groq.com/openai/v1',
        encryptSecret(groqKey),
        ts,
        ts
      );
      logAudit('system', 'seed.provider_imported', 'Imported live Groq provider');
    }

    const geminiKey = demoEnv.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '';
    if (geminiKey && geminiKey.length > 15 && !geminiKey.includes('your_gemini')) {
      insertProv.run(
        'gemini',
        'Google Gemini 3.5 Flash Lite',
        'verve-nova-gemini',
        'gemini-3.5-flash-lite',
        'https://generativelanguage.googleapis.com/v1beta/openai',
        encryptSecret(geminiKey),
        ts,
        ts
      );
      logAudit('system', 'seed.provider_imported', 'Imported live Google Gemini provider');
    }
  }
}

seedDatabase();

const BACKUP_DIR = path.join(DATA_DIR, 'backups');

function createDatabaseBackup(reason = 'auto') {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `verve-backup-${stamp}.db`;
  const dest = path.join(BACKUP_DIR, filename);
  const safeDest = dest.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${safeDest}'`);

  // Keep only last 7 backups
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const old of files.slice(7)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, old.name));
    } catch {
      // ignore
    }
  }
  logAudit('system', 'backup.created', `Created ${reason} backup: ${filename}`);
  return { filename, path: dest, size: fs.statSync(dest).size, created_at: nowIso() };
}

function listDatabaseBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((f) => {
      const st = fs.statSync(path.join(BACKUP_DIR, f));
      return { filename: f, size: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// Schedule automatic daily backup (if latest backup is >23h old, run on startup + every 24h)
try {
  const existing = listDatabaseBackups();
  const latestAgeMs = existing[0] ? Date.now() - new Date(existing[0].created_at).getTime() : Infinity;
  if (latestAgeMs > 23 * 60 * 60 * 1000) {
    createDatabaseBackup('daily');
  }
} catch {
  // non-fatal
}
setInterval(() => {
  try {
    createDatabaseBackup('daily');
  } catch {
    // non-fatal
  }
}, 24 * 60 * 60 * 1000).unref();

module.exports = {
  db,
  JWT_SECRET,
  PORTAL_ENV_PATH,
  DATA_DIR,
  BACKUP_DIR,
  encryptSecret,
  decryptSecret,
  maskSecret,
  hashApiKey,
  logAudit,
  getSetting,
  setSetting,
  nowIso,
  createDatabaseBackup,
  listDatabaseBackups,
};
