require('dotenv').config();
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pdfParse = require('pdf-parse');

const {
  db,
  JWT_SECRET,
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
} = require('./db');

const {
  PROVIDER_META,
  isCloudProvider,
  sanitizeMessages,
  performWebSearch,
  performDeepSearch,
  shouldAutoWebSearch,
  getAvailableProviders,
  getProviderBySlug,
  testProviderConnection,
  callUpstreamChat,
  retrieveCompanyContext,
  checkOllamaStatus,
} = require('./providers');

const app = express();
const PORT = Number(process.env.PORT || 3020);

const EXTRA_ORIGINS = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function isAllowedOrigin(origin) {
  if (!origin) return true; // allow CLI, curl, VS Code extensions
  if (EXTRA_ORIGINS.includes(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (/^https:\/\/([a-z0-9-]+\.)?vervenovatech\.com$/i.test(origin)) return true;
  return false;
}

app.use(
  cors({
    origin(origin, cb) {
      if (isAllowedOrigin(origin)) return cb(null, true);
      return cb(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
  })
);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '15mb' }));

// Login Brute-Force Protection (8 failed attempts / 15 min per IP or email)
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
const loginAttempts = new Map();

function getClientIp(req) {
  const fwd = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.ip || 'unknown';
}

function checkLoginRateLimit(key) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry) return { blocked: false };
  const recent = entry.filter((ts) => now - ts < LOGIN_WINDOW_MS);
  if (recent.length === 0) {
    loginAttempts.delete(key);
    return { blocked: false };
  }
  loginAttempts.set(key, recent);
  if (recent.length >= LOGIN_MAX_ATTEMPTS) {
    const retrySec = Math.ceil((LOGIN_WINDOW_MS - (now - recent[0])) / 1000);
    return { blocked: true, retrySec };
  }
  return { blocked: false };
}

function recordLoginFailure(key) {
  const now = Date.now();
  const recent = (loginAttempts.get(key) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
  recent.push(now);
  loginAttempts.set(key, recent);
}

function clearLoginFailures(key) {
  loginAttempts.delete(key);
}

function getMonthStartIso() {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

function getMonthlyTokenUsage(userId) {
  const row = db
    .prepare('SELECT COALESCE(SUM(total_tokens), 0) AS total FROM usage_logs WHERE user_id = ? AND created_at >= ?')
    .get(userId, getMonthStartIso());
  return Number(row?.total || 0);
}

function getEffectiveTokenLimit(userRow) {
  if (userRow && userRow.monthly_token_limit !== null && userRow.monthly_token_limit !== undefined) {
    return Number(userRow.monthly_token_limit);
  }
  return Number(getSetting('default_monthly_token_limit', '2000000'));
}

function checkUserTokenBudget(userId) {
  const u = db.prepare('SELECT id, role, monthly_token_limit FROM users WHERE id = ?').get(userId);
  if (!u || u.role === 'admin') return { allowed: true, used: getMonthlyTokenUsage(userId), limit: 0 };
  const limit = getEffectiveTokenLimit(u);
  const used = getMonthlyTokenUsage(userId);
  if (limit > 0 && used >= limit) {
    return { allowed: false, used, limit };
  }
  return { allowed: true, used, limit };
}

// Helper: Extract bearer token
function getBearer(req) {
  const h = req.headers.authorization || '';
  if (!h.toLowerCase().startsWith('bearer ')) return '';
  return h.slice(7).trim();
}

// Middleware: Portal session auth
function requireAuth(req, res, next) {
  const token = getBearer(req);
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db
      .prepare('SELECT id, name, email, role, department, active, created_at FROM users WHERE id = ?')
      .get(payload.sub);
    if (!user || !user.active) return res.status(401).json({ error: 'Account disabled or not found' });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

// Middleware: OpenAI-compatible Employee API Key auth (for VS Code / Roo Code / Cline)
function requireEmployeeApiKey(req, res, next) {
  const raw = getBearer(req);
  if (!raw || !raw.startsWith('vn-')) {
    return res.status(401).json({ error: { message: 'Invalid API key. Create one in Verve Nova Portal.' } });
  }
  const keyHash = hashApiKey(raw);
  const row = db
    .prepare(
      `SELECT k.*, u.name AS user_name, u.email AS user_email, u.role AS user_role, u.department AS user_department, u.active AS user_active
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = ?`
    )
    .get(keyHash);

  if (!row || !row.active || !row.user_active) {
    return res.status(401).json({ error: { message: 'API key revoked or employee account disabled.' } });
  }
  req.apiKey = row;
  next();
}

function recordUsage({ userId, apiKeyId, source, providerType, modelSlug, promptTokens, completionTokens }) {
  const pt = Math.max(0, Number(promptTokens) || 0);
  const ct = Math.max(0, Number(completionTokens) || 0);
  const total = pt + ct;
  const ts = nowIso();

  db.prepare(
    `INSERT INTO usage_logs (user_id, api_key_id, source, provider_type, model_slug, prompt_tokens, completion_tokens, total_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(userId || null, apiKeyId || null, source, providerType, modelSlug, pt, ct, total, ts);

  if (apiKeyId) {
    db.prepare(
      `UPDATE api_keys
       SET request_count = request_count + 1,
           total_tokens = total_tokens + ?,
           last_used_at = ?
       WHERE id = ?`
    ).run(total, ts, apiKeyId);
  }
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

// ============================================================
// AUTH ROUTES
// ============================================================
app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

  const ipKey = `ip:${getClientIp(req)}`;
  const emailKey = `email:${email}`;
  const ipLimit = checkLoginRateLimit(ipKey);
  const emailLimit = checkLoginRateLimit(emailKey);
  if (ipLimit.blocked || emailLimit.blocked) {
    const retrySec = Math.max(ipLimit.retrySec || 0, emailLimit.retrySec || 0);
    logAudit(email, 'auth.rate_limited', `Blocked login attempt from ${getClientIp(req)}`);
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${Math.max(1, Math.ceil(retrySec / 60))} minute(s).`,
    });
  }

  const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    recordLoginFailure(ipKey);
    recordLoginFailure(emailKey);
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!user.active) {
    return res.status(403).json({ error: 'Your account has been disabled by admin' });
  }

  clearLoginFailures(ipKey);
  clearLoginFailures(emailKey);
  const token = jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: '24h' });
  logAudit(user.email, 'auth.login', 'Signed in to portal');

  res.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      department: user.department,
      created_at: user.created_at,
    },
  });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const budget = checkUserTokenBudget(req.user.id);
  res.json({
    user: req.user,
    maxKeysPerEmployee: Number(getSetting('max_keys_per_employee', '2')),
    monthlyUsage: budget.used,
    monthlyLimit: budget.limit,
  });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    bcrypt.hashSync(newPassword, 10),
    req.user.id
  );
  logAudit(req.user.email, 'auth.password_changed', 'User changed own password');
  res.json({ ok: true });
});

// ============================================================
// PUBLIC-TO-AUTH: LIVE AVAILABLE MODELS (NO FAKE PLACEHOLDERS)
// ============================================================
app.get('/api/models', requireAuth, async (req, res) => {
  const live = await getAvailableProviders(false);
  res.json({
    models: live.map((p) => ({
      id: p.id,
      model_slug: p.model_slug,
      display_name: p.display_name,
      provider_type: p.provider_type,
      provider_label: p.provider_label,
      upstream_model: p.upstream_model,
      status_note: p.status_note,
    })),
  });
});

// ============================================================
// EMPLOYEE PERSONAL API KEYS (STRICT MAX 2 ACTIVE PER EMPLOYEE)
// ============================================================
app.get('/api/keys', requireAuth, (req, res) => {
  const keys = db
    .prepare(
      `SELECT id, name, key_prefix, active, request_count, total_tokens, last_used_at, created_at
       FROM api_keys
       WHERE user_id = ?
       ORDER BY id DESC`
    )
    .all(req.user.id);
  const maxKeys = Number(getSetting('max_keys_per_employee', '2'));
  const activeCount = keys.filter((k) => k.active === 1).length;
  res.json({ keys, maxKeys, activeCount });
});

app.post('/api/keys', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Key name is required' });

  const maxKeys = Number(getSetting('max_keys_per_employee', '2'));
  const activeCount = db
    .prepare('SELECT COUNT(*) AS c FROM api_keys WHERE user_id = ? AND active = 1')
    .get(req.user.id).c;

  if (activeCount >= maxKeys) {
    return res.status(400).json({
      error: `Maximum ${maxKeys} active API keys allowed per employee. Revoke an existing key to create a new one.`,
    });
  }

  const rawKey = `vn-${crypto.randomBytes(20).toString('hex')}`;
  const prefix = `${rawKey.slice(0, 8)}••••${rawKey.slice(-4)}`;
  const keyHash = hashApiKey(rawKey);

  const info = db
    .prepare(
      `INSERT INTO api_keys (user_id, name, key_prefix, key_hash, active, request_count, total_tokens, created_at)
       VALUES (?, ?, ?, ?, 1, 0, 0, ?)`
    )
    .run(req.user.id, name, prefix, keyHash, nowIso());

  logAudit(req.user.email, 'key.created', `Created API key "${name}" (${prefix})`);

  res.status(201).json({
    id: Number(info.lastInsertRowid),
    name,
    key_prefix: prefix,
    plain_key: rawKey,
    message: 'Save this key now — it will not be shown again.',
  });
});

app.patch('/api/keys/:id', requireAuth, (req, res) => {
  const keyId = Number(req.params.id);
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Key name is required' });

  const row = db
    .prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ?')
    .get(keyId, req.user.id);
  if (!row) return res.status(404).json({ error: 'API key not found' });

  db.prepare('UPDATE api_keys SET name = ? WHERE id = ?').run(name, keyId);
  logAudit(req.user.email, 'key.renamed', `Renamed key #${keyId} to "${name}"`);
  res.json({ ok: true });
});

app.delete('/api/keys/:id', requireAuth, (req, res) => {
  const keyId = Number(req.params.id);
  const row = db
    .prepare('SELECT * FROM api_keys WHERE id = ? AND user_id = ?')
    .get(keyId, req.user.id);
  if (!row) return res.status(404).json({ error: 'API key not found' });

  db.prepare('UPDATE api_keys SET active = 0 WHERE id = ?').run(keyId);
  logAudit(req.user.email, 'key.revoked', `Revoked API key "${row.name}" (${row.key_prefix})`);
  res.json({ ok: true });
});

// ============================================================
// KNOWLEDGE BASE (DEPARTMENT-SCOPED VEREVE NOVA DATA)
// ============================================================
app.get('/api/docs', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT id, title, category, department, content, updated_by, updated_at FROM knowledge_docs ORDER BY id DESC')
    .all();

  if (req.user.role === 'admin') {
    return res.json({ docs: rows });
  }
  const allowed = ['all', String(req.user.department || 'general').toLowerCase()];
  res.json({
    docs: rows.filter((d) => allowed.includes(String(d.department).toLowerCase())),
  });
});

app.post('/api/admin/docs', requireAuth, requireAdmin, (req, res) => {
  const title = String(req.body?.title || '').trim();
  const category = String(req.body?.category || 'company').trim();
  const department = String(req.body?.department || 'all').trim().toLowerCase();
  const content = String(req.body?.content || '').trim();
  if (!title || !content) return res.status(400).json({ error: 'Title and content are required' });

  const info = db
    .prepare(
      'INSERT INTO knowledge_docs (title, category, department, content, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(title, category, department, content, req.user.email, nowIso());

  logAudit(req.user.email, 'doc.created', `Added knowledge doc "${title}" (${department})`);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

app.post('/api/admin/docs/upload', requireAuth, requireAdmin, async (req, res) => {
  try {
    const filename = String(req.body?.filename || '').trim();
    const fileBase64 = String(req.body?.fileBase64 || '').trim();
    const department = String(req.body?.department || 'all').trim().toLowerCase();
    const category = String(req.body?.category || 'company').trim();
    const customTitle = String(req.body?.title || '').trim();

    if (!filename || !fileBase64) {
      return res.status(400).json({ error: 'File name and file data are required' });
    }

    const base64Clean = fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64;
    const buffer = Buffer.from(base64Clean, 'base64');
    if (buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ error: 'File exceeds 10 MB limit' });
    }

    const ext = path.extname(filename).toLowerCase();
    let extracted = '';
    if (ext === '.pdf') {
      const parsed = await pdfParse(buffer);
      extracted = String(parsed?.text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    } else if (['.txt', '.md', '.csv', '.json', '.log', '.yaml', '.yml'].includes(ext)) {
      extracted = buffer.toString('utf8').trim();
    } else {
      return res.status(400).json({ error: 'Supported formats: .pdf, .txt, .md, .csv, .json' });
    }

    if (!extracted) {
      return res.status(400).json({ error: 'Could not extract readable text from this file (scanned image PDFs need OCR).' });
    }

    const title = customTitle || path.basename(filename, ext);
    const info = db
      .prepare(
        'INSERT INTO knowledge_docs (title, category, department, content, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(title, category, department, extracted.slice(0, 200000), req.user.email, nowIso());

    logAudit(req.user.email, 'doc.uploaded', `Uploaded ${filename} (${extracted.length} chars) to ${department}`);
    res.status(201).json({ id: Number(info.lastInsertRowid), title, chars: extracted.length });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to parse uploaded file' });
  }
});

app.put('/api/admin/docs/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const title = String(req.body?.title || '').trim();
  const category = String(req.body?.category || 'company').trim();
  const department = String(req.body?.department || 'all').trim().toLowerCase();
  const content = String(req.body?.content || '').trim();
  if (!title || !content) return res.status(400).json({ error: 'Title and content are required' });

  db.prepare(
    'UPDATE knowledge_docs SET title = ?, category = ?, department = ?, content = ?, updated_by = ?, updated_at = ? WHERE id = ?'
  ).run(title, category, department, content, req.user.email, nowIso(), id);

  logAudit(req.user.email, 'doc.updated', `Updated knowledge doc "${title}" (#${id})`);
  res.json({ ok: true });
});

app.delete('/api/admin/docs/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT title FROM knowledge_docs WHERE id = ?').get(id);
  db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id);
  logAudit(req.user.email, 'doc.deleted', `Deleted knowledge doc "${row?.title || id}"`);
  res.json({ ok: true });
});

// ============================================================
// CHAT WORKSPACE (BUILT-IN VEREVE NOVA RAG + SAVED HISTORY)
// ============================================================
app.get('/api/conversations', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      'SELECT id, title, model_slug, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC'
    )
    .all(req.user.id);
  res.json({ conversations: rows });
});

app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  const conv = db
    .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
    .get(convId, req.user.id);
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });

  const messages = db
    .prepare('SELECT id, role, content, model_slug, tokens, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC')
    .all(convId);
  res.json({ conversation: conv, messages });
});

app.delete('/api/conversations/:id', requireAuth, (req, res) => {
  const convId = Number(req.params.id);
  db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(convId, req.user.id);
  res.json({ ok: true });
});

app.post('/api/chat', requireAuth, async (req, res) => {
  try {
    const modelSlug = String(req.body?.model_slug || '').trim();
    const userMessage = String(req.body?.message || '').trim();
    const mode = String(req.body?.mode || 'normal').trim().toLowerCase();
    const useCompanyContext = req.body?.useCompanyContext !== false;
    const autoWebSearch = req.body?.autoWebSearch !== false;
    const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments.slice(0, 5) : [];
    let convId = req.body?.conversation_id ? Number(req.body.conversation_id) : null;

    if (!userMessage && attachments.length === 0) {
      return res.status(400).json({ error: 'Message or attachment is required' });
    }

    const providerRow = getProviderBySlug(modelSlug);
    if (!providerRow) {
      return res.status(400).json({ error: 'Selected model is not available. Contact admin.' });
    }

    const budget = checkUserTokenBudget(req.user.id);
    if (!budget.allowed) {
      return res.status(429).json({
        error: `Monthly token limit reached (${budget.used.toLocaleString()} / ${budget.limit.toLocaleString()} tokens). Contact admin to increase quota.`,
      });
    }

    const maskPii = isCloudProvider(providerRow) && getSetting('mask_pii_on_cloud', '1') === '1';
    const wantStream = Boolean(req.body?.stream);

    const ts = nowIso();
    const displayPrompt = userMessage || `Analyze attached file(s): ${attachments.map((a) => a.name).join(', ')}`;
    if (convId) {
      const owned = db
        .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
        .get(convId, req.user.id);
      if (owned) {
        db.prepare('UPDATE conversations SET model_slug = ?, updated_at = ? WHERE id = ?').run(
          modelSlug,
          ts,
          convId
        );
      } else {
        convId = null; // Conversation was deleted/stale — transparently start a fresh one
      }
    }
    if (!convId) {
      const title = displayPrompt.slice(0, 52) + (displayPrompt.length > 52 ? '…' : '');
      const info = db
        .prepare(
          'INSERT INTO conversations (user_id, title, model_slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(req.user.id, title, modelSlug, ts, ts);
      convId = Number(info.lastInsertRowid);
    }

    // Separate text/code files and images
    const textFiles = attachments.filter((a) => a && a.kind === 'file' && a.content);
    const imageFiles = attachments.filter((a) => a && a.kind === 'image' && a.dataUrl);

    let storedUserText = displayPrompt;
    if (attachments.length > 0) {
      const tag = attachments.map((a) => `[Attached: ${a.name}]`).join(' ');
      storedUserText = `${tag}\n${displayPrompt}`;
    }

    const { messages: cleanUserArr, hadSecrets } = sanitizeMessages([{ role: 'user', content: storedUserText }], maskPii);
    const safeStoredText = cleanUserArr[0].content;

    db.prepare(
      'INSERT INTO messages (conversation_id, role, content, model_slug, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(convId, 'user', safeStoredText, modelSlug, estimateTokens(safeStoredText), ts);

    const history = db
      .prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id ASC')
      .all(convId)
      .slice(-16);

    let systemPrompt = getSetting('company_system_prompt', '');
    let contextSources = [];
    if (useCompanyContext && displayPrompt) {
      const docs = retrieveCompanyContext(displayPrompt, req.user.role, req.user.department, 3);
      if (docs.length > 0) {
        contextSources = docs.map((d) => ({ id: d.id, title: d.title, department: d.department }));
        const block = docs.map((d) => `### ${d.title}\n${d.content}`).join('\n\n');
        systemPrompt += `\n\nAuthorized Verve Nova Internal Context (use when relevant):\n${block}`;
      }
    }

    // Web Search / Deep Search (also runs automatically when autoWebSearch is ON & no company doc matched)
    let webSources = [];
    let webSearchTriggered = false;
    const shouldSearch =
      mode === 'web_search' ||
      mode === 'deep_search' ||
      (autoWebSearch && mode === 'normal' && shouldAutoWebSearch(displayPrompt, contextSources.length > 0));

    if (shouldSearch && displayPrompt) {
      webSearchTriggered = true;
      webSources =
        mode === 'deep_search'
          ? await performDeepSearch(displayPrompt)
          : await performWebSearch(displayPrompt, 5);

      if (webSources.length > 0) {
        const webBlock = webSources
          .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}`)
          .join('\n\n');
        systemPrompt += `\n\nLive Web Search Results (Current date: ${new Date().toDateString()}):\n${webBlock}\n\nInstructions: Use these live results to give an accurate, up-to-date answer. Cite sources inline as [1], [2], etc. If the results don't clearly answer, be honest about it.`;
      }
    }

    // Mode-specific behavior instructions
    if (mode === 'thinking') {
      systemPrompt +=
        '\n\nMode: THINKING. First write your concise step-by-step reasoning inside <reasoning>...</reasoning> tags, then immediately provide the clear final answer outside the tags.';
    } else if (mode === 'plan') {
      systemPrompt +=
        '\n\nMode: PLANNING. Respond with a crisp, executive Action Plan containing:\n1. Goal\n2. Phased Execution Steps (with clear checklist bullets)\n3. Key Risks & Mitigations\n4. Immediate Next Step.';
    } else if (mode === 'deep_search') {
      systemPrompt +=
        '\n\nMode: DEEP RESEARCH. Synthesize all retrieved web results into a structured brief with Summary, Key Findings (with citations [1], [2]), and Practical Takeaways.';
    }

    // Build final user turn (attach full text file contents + optional multimodal images)
    let augmentedUserContent = displayPrompt;
    if (textFiles.length > 0) {
      const fileBlock = textFiles
        .map((f) => {
          const safe = sanitizeMessages([{ role: 'user', content: String(f.content).slice(0, 20000) }], maskPii).messages[0].content;
          return `--- File: ${f.name} ---\n${safe}\n--- End File ---`;
        })
        .join('\n\n');
      augmentedUserContent = `${fileBlock}\n\nUser Question: ${displayPrompt}`;
    }

    const sanitizedLatest = sanitizeMessages([{ role: 'user', content: augmentedUserContent }], maskPii).messages[0].content;
    const priorHistory = history.slice(0, -1).map((m) => ({ role: m.role, content: m.content }));
    const latestUserPayload =
      imageFiles.length > 0
        ? [
            { type: 'text', text: sanitizedLatest },
            ...imageFiles.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
          ]
        : sanitizedLatest;

    const upstreamMessages = [
      { role: 'system', content: systemPrompt },
      ...priorHistory,
      { role: 'user', content: latestUserPayload },
    ];

    if (wantStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      const sendEvent = (obj) => {
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      };

      sendEvent({
        type: 'meta',
        conversation_id: convId,
        sources: contextSources,
        webSources,
        webSearchTriggered,
        mode,
        redacted_secret: hadSecrets,
      });

      const upstreamRes = await callUpstreamChat({
        providerRow,
        messages: upstreamMessages,
        stream: true,
        temperature: mode === 'plan' ? 0.25 : 0.35,
      });

      const reader = upstreamRes.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let fullText = '';
      let fullReasoning = '';
      let usageObj = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const payloadStr = line.slice(5).trim();
          if (payloadStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payloadStr);
            if (parsed.usage) usageObj = parsed.usage;
            const delta = parsed?.choices?.[0]?.delta || {};
            if (delta.reasoning_content) {
              fullReasoning += delta.reasoning_content;
              sendEvent({ type: 'reasoning', content: delta.reasoning_content });
            }
            if (delta.content) {
              fullText += delta.content;
              sendEvent({ type: 'delta', content: delta.content });
            }
          } catch {
            // ignore partial JSON chunks
          }
        }
      }

      let finalReply = fullText || 'No response returned from provider.';
      const rMatch = finalReply.match(/<reasoning>([\s\S]*?)<\/reasoning>/i);
      if (rMatch) {
        fullReasoning = (fullReasoning ? `${fullReasoning}\n` : '') + rMatch[1].trim();
        finalReply = finalReply.replace(rMatch[0], '').trim();
      }

      const promptTokens = usageObj?.prompt_tokens ?? estimateTokens(JSON.stringify(upstreamMessages));
      const completionTokens = usageObj?.completion_tokens ?? estimateTokens(finalReply);

      db.prepare(
        'INSERT INTO messages (conversation_id, role, content, model_slug, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(convId, 'assistant', finalReply, modelSlug, completionTokens, nowIso());

      recordUsage({
        userId: req.user.id,
        apiKeyId: null,
        source: 'portal_chat',
        providerType: providerRow.provider_type,
        modelSlug,
        promptTokens,
        completionTokens,
      });

      sendEvent({
        type: 'done',
        conversation_id: convId,
        reply: finalReply,
        reasoning: fullReasoning.trim(),
        sources: contextSources,
        webSources,
        webSearchTriggered,
        mode,
        redacted_secret: hadSecrets,
        usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      });
      res.end();
      return;
    }

    const upstreamRes = await callUpstreamChat({
      providerRow,
      messages: upstreamMessages,
      stream: false,
      temperature: mode === 'plan' ? 0.25 : 0.35,
    });
    const data = await upstreamRes.json();
    let reply = data?.choices?.[0]?.message?.content || 'No response returned from provider.';

    // Extract optional <reasoning>...</reasoning> block for collapsible UI
    let reasoning = '';
    const rMatch = reply.match(/<reasoning>([\s\S]*?)<\/reasoning>/i);
    if (rMatch) {
      reasoning = rMatch[1].trim();
      reply = reply.replace(rMatch[0], '').trim();
    } else if (data?.choices?.[0]?.message?.reasoning_content) {
      reasoning = String(data.choices[0].message.reasoning_content).trim();
    }

    const promptTokens = data?.usage?.prompt_tokens ?? estimateTokens(JSON.stringify(upstreamMessages));
    const completionTokens = data?.usage?.completion_tokens ?? estimateTokens(reply);

    db.prepare(
      'INSERT INTO messages (conversation_id, role, content, model_slug, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(convId, 'assistant', reply, modelSlug, completionTokens, nowIso());

    recordUsage({
      userId: req.user.id,
      apiKeyId: null,
      source: 'portal_chat',
      providerType: providerRow.provider_type,
      modelSlug,
      promptTokens,
      completionTokens,
    });

    res.json({
      conversation_id: convId,
      reply,
      reasoning,
      sources: contextSources,
      webSources,
      webSearchTriggered,
      mode,
      redacted_secret: hadSecrets,
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Failed to generate response' });
  }
});

// ============================================================
// OPENAI-COMPATIBLE GATEWAY FOR VS CODE (ROO CODE / CLINE / CONTINUE)
// Authenticated via personal employee key (vn-...)
// ============================================================
app.get('/v1/models', requireEmployeeApiKey, async (req, res) => {
  const live = await getAvailableProviders(false);
  res.json({
    object: 'list',
    data: live.map((p) => ({
      id: p.model_slug,
      object: 'model',
      created: Math.floor(new Date(p.created_at).getTime() / 1000),
      owned_by: 'verve-nova-technologies',
    })),
  });
});

app.post('/v1/chat/completions', requireEmployeeApiKey, async (req, res) => {
  try {
    const requestedModel = String(req.body?.model || '').trim();
    const providerRow = getProviderBySlug(requestedModel);
    if (!providerRow) {
      return res.status(404).json({
        error: { message: `Model "${requestedModel}" is not enabled or unavailable.` },
      });
    }

    const budget = checkUserTokenBudget(req.apiKey.user_id);
    if (!budget.allowed) {
      return res.status(429).json({
        error: {
          message: `Monthly token limit reached (${budget.used.toLocaleString()} / ${budget.limit.toLocaleString()} tokens). Contact admin.`,
        },
      });
    }

    const maskPii = isCloudProvider(providerRow) && getSetting('mask_pii_on_cloud', '1') === '1';
    const incomingMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const strippedMessages = incomingMessages.map((m) => {
      if (!m || typeof m !== 'object') return m;
      const { reasoning_content, reasoning, ...rest } = m;
      return rest;
    });
    const { messages: cleanMessages } = sanitizeMessages(strippedMessages, maskPii);
    const stream = Boolean(req.body?.stream);

    const companyPrompt = getSetting('company_system_prompt', '');
    const hasSystem = cleanMessages.some((m) => m.role === 'system');
    const finalMessages = hasSystem
      ? cleanMessages
      : [{ role: 'system', content: companyPrompt }, ...cleanMessages];

    const upstreamRes = await callUpstreamChat({
      providerRow,
      messages: finalMessages,
      stream,
      temperature: req.body?.temperature ?? 0.2,
      max_tokens: req.body?.max_tokens,
      tools: req.body?.tools,
      tool_choice: req.body?.tool_choice,
    });

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      let collectedChars = 0;
      const reader = upstreamRes.body.getReader();
      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        collectedChars += chunk.length;
        res.write(chunk);
      }
      res.end();

      recordUsage({
        userId: req.apiKey.user_id,
        apiKeyId: req.apiKey.id,
        source: 'vscode_api',
        providerType: providerRow.provider_type,
        modelSlug: providerRow.model_slug,
        promptTokens: estimateTokens(JSON.stringify(finalMessages)),
        completionTokens: Math.max(1, Math.ceil(collectedChars / 16)),
      });
      return;
    }

    const data = await upstreamRes.json();
    const promptTokens = data?.usage?.prompt_tokens ?? estimateTokens(JSON.stringify(finalMessages));
    const completionTokens =
      data?.usage?.completion_tokens ?? estimateTokens(data?.choices?.[0]?.message?.content || '');

    recordUsage({
      userId: req.apiKey.user_id,
      apiKeyId: req.apiKey.id,
      source: 'vscode_api',
      providerType: providerRow.provider_type,
      modelSlug: providerRow.model_slug,
      promptTokens,
      completionTokens,
    });

    res.json(data);
  } catch (err) {
    res.status(err.status || 500).json({ error: { message: err.message || 'Gateway error' } });
  }
});

// ============================================================
// ADMIN ROUTES
// ============================================================
app.get('/api/admin/overview', requireAuth, requireAdmin, async (req, res) => {
  const employeeCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const activeEmployees = db.prepare('SELECT COUNT(*) AS c FROM users WHERE active = 1').get().c;
  const activeKeys = db.prepare('SELECT COUNT(*) AS c FROM api_keys WHERE active = 1').get().c;
  const usageAgg = db
    .prepare(
      'SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens FROM usage_logs'
    )
    .get();
  const liveProviders = await getAvailableProviders(false);

  const byUser = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.department, u.role, u.active,
              COUNT(DISTINCT CASE WHEN k.active = 1 THEN k.id END) AS active_keys,
              COALESCE(SUM(ul.total_tokens), 0) AS total_tokens,
              COUNT(ul.id) AS total_requests
       FROM users u
       LEFT JOIN api_keys k ON k.user_id = u.id
       LEFT JOIN usage_logs ul ON ul.user_id = u.id
       GROUP BY u.id
       ORDER BY total_tokens DESC, u.id ASC`
    )
    .all();

  res.json({
    kpis: {
      employeeCount,
      activeEmployees,
      activeKeys,
      totalRequests: usageAgg.requests,
      totalTokens: usageAgg.tokens,
      liveModels: liveProviders.length,
    },
    liveProviders: liveProviders.map((p) => ({
      id: p.id,
      display_name: p.display_name,
      model_slug: p.model_slug,
      provider_label: p.provider_label,
      status_note: p.status_note,
    })),
    byUser,
  });
});

// Admin: Employees CRUD
app.get('/api/admin/employees', requireAuth, requireAdmin, (req, res) => {
  const monthStart = getMonthStartIso();
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.department, u.active, u.monthly_token_limit, u.created_at,
              (SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id AND k.active = 1) AS active_keys,
              (SELECT COALESCE(SUM(ul.total_tokens), 0) FROM usage_logs ul WHERE ul.user_id = u.id) AS total_tokens,
              (SELECT COALESCE(SUM(ul.total_tokens), 0) FROM usage_logs ul WHERE ul.user_id = u.id AND ul.created_at >= ?) AS monthly_tokens,
              (SELECT COUNT(*) FROM usage_logs ul WHERE ul.user_id = u.id) AS total_requests
       FROM users u
       ORDER BY u.id ASC`
    )
    .all(monthStart);
  res.json({ employees: rows });
});

app.post('/api/admin/employees', requireAuth, requireAdmin, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const department = String(req.body?.department || 'general').trim().toLowerCase();
  const role = req.body?.role === 'admin' ? 'admin' : 'employee';
  const monthlyLimit =
    req.body?.monthly_token_limit !== undefined && req.body?.monthly_token_limit !== ''
      ? Math.max(0, Number(req.body.monthly_token_limit) || 0)
      : null;

  if (!name || !email || password.length < 6) {
    return res.status(400).json({ error: 'Name, email, and password (min 6 chars) are required' });
  }

  const exists = db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email);
  if (exists) return res.status(409).json({ error: 'An employee with this email already exists' });

  const info = db
    .prepare(
      'INSERT INTO users (name, email, password_hash, role, department, active, monthly_token_limit, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)'
    )
    .run(name, email, bcrypt.hashSync(password, 10), role, department, monthlyLimit, nowIso());

  logAudit(req.user.email, 'employee.created', `Created ${role} account ${email} (${department})`);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

app.patch('/api/admin/employees/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'Employee not found' });

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
  const department =
    req.body?.department !== undefined ? String(req.body.department).trim().toLowerCase() : target.department;
  const role = req.body?.role !== undefined ? (req.body.role === 'admin' ? 'admin' : 'employee') : target.role;
  const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : target.active;
  const monthlyLimit =
    req.body?.monthly_token_limit !== undefined
      ? req.body.monthly_token_limit === '' || req.body.monthly_token_limit === null
        ? null
        : Math.max(0, Number(req.body.monthly_token_limit) || 0)
      : target.monthly_token_limit;

  if (id === req.user.id && active === 0) {
    return res.status(400).json({ error: 'You cannot disable your own admin account' });
  }

  db.prepare('UPDATE users SET name = ?, department = ?, role = ?, active = ?, monthly_token_limit = ? WHERE id = ?').run(
    name,
    department,
    role,
    active,
    monthlyLimit,
    id
  );

  if (req.body?.newPassword) {
    const newPass = String(req.body.newPassword);
    if (newPass.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(newPass, 10), id);
    logAudit(req.user.email, 'employee.password_reset', `Reset password for ${target.email}`);
  } else {
    logAudit(req.user.email, 'employee.updated', `Updated ${target.email} (active=${active}, dept=${department})`);
  }

  res.json({ ok: true });
});

app.delete('/api/admin/employees/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
  const target = db.prepare('SELECT email FROM users WHERE id = ?').get(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  logAudit(req.user.email, 'employee.deleted', `Deleted employee ${target?.email || id}`);
  res.json({ ok: true });
});

// Admin: All Employee API Keys + Usage Monitor
app.get('/api/admin/keys', requireAuth, requireAdmin, (req, res) => {
  const keys = db
    .prepare(
      `SELECT k.id, k.name, k.key_prefix, k.active, k.request_count, k.total_tokens, k.last_used_at, k.created_at,
              u.id AS user_id, u.name AS user_name, u.email AS user_email, u.department AS user_department
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       ORDER BY k.active DESC, k.total_tokens DESC, k.id DESC`
    )
    .all();
  res.json({ keys });
});

app.delete('/api/admin/keys/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare(
      'SELECT k.name, k.key_prefix, u.email FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.id = ?'
    )
    .get(id);
  if (!row) return res.status(404).json({ error: 'API key not found' });

  db.prepare('UPDATE api_keys SET active = 0 WHERE id = ?').run(id);
  logAudit(req.user.email, 'admin.key_revoked', `Revoked ${row.email}'s key "${row.name}" (${row.key_prefix})`);
  res.json({ ok: true });
});

// Admin: Dynamic Providers & Models CRUD (rotate key, rename, add, enable/disable)
app.get('/api/admin/providers', requireAuth, requireAdmin, async (req, res) => {
  const all = await getAvailableProviders(true);
  const ollamaProbe = await checkOllamaStatus('http://localhost:11434');
  res.json({
    providers: all.map((p) => ({
      id: p.id,
      provider_type: p.provider_type,
      provider_label: p.provider_label,
      display_name: p.display_name,
      model_slug: p.model_slug,
      upstream_model: p.upstream_model,
      base_url: p.base_url,
      masked_key: maskSecret(decryptSecret(p.api_key_encrypted)),
      has_key: p.has_key,
      enabled: Boolean(p.enabled),
      available: p.available,
      status_note: p.status_note,
      updated_at: p.updated_at,
    })),
    ollamaDetected: ollamaProbe,
    meta: PROVIDER_META,
  });
});

app.post('/api/admin/providers', requireAuth, requireAdmin, (req, res) => {
  const providerType = String(req.body?.provider_type || 'openai_compat').trim();
  const displayName = String(req.body?.display_name || '').trim();
  const modelSlug = String(req.body?.model_slug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\-_]/g, '-');
  const upstreamModel = String(req.body?.upstream_model || '').trim();
  const meta = PROVIDER_META[providerType] || PROVIDER_META.openai_compat;
  const baseUrl = String(req.body?.base_url || meta.defaultBaseUrl).trim();
  const apiKey = String(req.body?.api_key || '').trim();

  if (!displayName || !modelSlug || !upstreamModel) {
    return res.status(400).json({ error: 'Display name, Model ID, and Upstream Model are required' });
  }
  if (meta.requiresKey && !apiKey) {
    return res.status(400).json({ error: `${meta.label} requires an API key` });
  }

  const dup = db.prepare('SELECT id FROM providers WHERE model_slug = ?').get(modelSlug);
  if (dup) return res.status(409).json({ error: `Model ID "${modelSlug}" already exists` });

  const ts = nowIso();
  const info = db
    .prepare(
      `INSERT INTO providers (provider_type, display_name, model_slug, upstream_model, base_url, api_key_encrypted, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(providerType, displayName, modelSlug, upstreamModel, baseUrl, encryptSecret(apiKey), ts, ts);

  logAudit(req.user.email, 'provider.created', `Added provider "${displayName}" (${providerType} / ${modelSlug})`);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});

app.patch('/api/admin/providers/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Provider not found' });

  const displayName =
    req.body?.display_name !== undefined ? String(req.body.display_name).trim() : existing.display_name;
  const upstreamModel =
    req.body?.upstream_model !== undefined ? String(req.body.upstream_model).trim() : existing.upstream_model;
  const baseUrl =
    req.body?.base_url !== undefined ? String(req.body.base_url).trim() : existing.base_url;
  const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : existing.enabled;
  const newApiKey =
    req.body?.api_key !== undefined && String(req.body.api_key).trim() !== ''
      ? encryptSecret(String(req.body.api_key).trim())
      : existing.api_key_encrypted;

  db.prepare(
    `UPDATE providers
     SET display_name = ?, upstream_model = ?, base_url = ?, api_key_encrypted = ?, enabled = ?, updated_at = ?
     WHERE id = ?`
  ).run(displayName, upstreamModel, baseUrl, newApiKey, enabled, nowIso(), id);

  const keyRotated = req.body?.api_key && String(req.body.api_key).trim() !== '';
  logAudit(
    req.user.email,
    'provider.updated',
    `Updated "${displayName}" (${existing.model_slug})${keyRotated ? ' [API key rotated]' : ''}`
  );
  res.json({ ok: true });
});

app.post('/api/admin/providers/:id/test', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Provider not found' });

  const result = await testProviderConnection(row);
  res.json(result);
});

app.delete('/api/admin/providers/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT display_name, model_slug FROM providers WHERE id = ?').get(id);
  db.prepare('DELETE FROM providers WHERE id = ?').run(id);
  logAudit(req.user.email, 'provider.deleted', `Deleted provider "${row?.display_name || id}" (${row?.model_slug || ''})`);
  res.json({ ok: true });
});

// Admin: Settings (System prompt, max keys, monthly token limit, PII masking)
app.get('/api/admin/settings', requireAuth, requireAdmin, (req, res) => {
  res.json({
    company_system_prompt: getSetting('company_system_prompt', ''),
    max_keys_per_employee: Number(getSetting('max_keys_per_employee', '2')),
    default_monthly_token_limit: Number(getSetting('default_monthly_token_limit', '2000000')),
    mask_pii_on_cloud: getSetting('mask_pii_on_cloud', '1') === '1',
  });
});

app.put('/api/admin/settings', requireAuth, requireAdmin, (req, res) => {
  if (req.body?.company_system_prompt !== undefined) {
    setSetting('company_system_prompt', String(req.body.company_system_prompt));
  }
  if (req.body?.max_keys_per_employee !== undefined) {
    const n = Math.max(1, Math.min(5, Number(req.body.max_keys_per_employee) || 2));
    setSetting('max_keys_per_employee', String(n));
  }
  if (req.body?.default_monthly_token_limit !== undefined) {
    const lim = Math.max(0, Number(req.body.default_monthly_token_limit) || 0);
    setSetting('default_monthly_token_limit', String(lim));
  }
  if (req.body?.mask_pii_on_cloud !== undefined) {
    setSetting('mask_pii_on_cloud', req.body.mask_pii_on_cloud ? '1' : '0');
  }
  logAudit(req.user.email, 'settings.updated', 'Updated company AI settings / governance controls');
  res.json({ ok: true });
});

// Admin: Database Backups
app.get('/api/admin/backups', requireAuth, requireAdmin, (req, res) => {
  res.json({ backups: listDatabaseBackups() });
});

app.post('/api/admin/backups', requireAuth, requireAdmin, (req, res) => {
  try {
    const info = createDatabaseBackup('manual');
    res.status(201).json({ backup: info });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Backup failed' });
  }
});

app.get('/api/admin/backups/:filename', requireAuth, requireAdmin, (req, res) => {
  const safeName = path.basename(String(req.params.filename || ''));
  if (!safeName.endsWith('.db')) return res.status(400).json({ error: 'Invalid backup file' });
  const fullPath = path.join(BACKUP_DIR, safeName);
  if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Backup not found' });
  res.download(fullPath, safeName);
});

// Admin: Audit Logs
app.get('/api/admin/audit', requireAuth, requireAdmin, (req, res) => {
  const logs = db
    .prepare('SELECT id, actor_email, action, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 120')
    .all();
  res.json({ logs });
});

// ============================================================
// SERVE BUILT FRONTEND
// ============================================================
const DIST_DIR = path.join(__dirname, '..', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/v1')) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`Verve Nova Technologies Private AI Portal running at http://localhost:${PORT}`);
});
