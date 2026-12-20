const { db, decryptSecret, getSetting } = require('./db');

const PROVIDER_META = {
  groq: {
    label: 'Groq Cloud',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
  },
  gemini: {
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresKey: true,
  },
  ollama: {
    label: 'Docker / Local (Ollama)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
  },
  openai_compat: {
    label: 'OpenAI-Compatible / Local',
    defaultBaseUrl: 'http://localhost:11435/v1',
    requiresKey: false,
  },
};

const SECRET_PATTERNS = [
  /gsk_[A-Za-z0-9]{20,}/g,
  /tvly-[A-Za-z0-9_\-]{16,}/g,
  /AQ\.[A-Za-z0-9_\-]{20,}/g,
  /sk-[A-Za-z0-9_\-]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /vn-[a-f0-9]{24,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const PII_PATTERNS = [
  // Indian Aadhaar (12 digits with optional spaces/hyphens)
  { re: /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g, mask: '[REDACTED_AADHAAR]' },
  // Indian PAN (ABCDE1234F)
  { re: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, mask: '[REDACTED_PAN]' },
  // Payment Card (13-16 digits)
  { re: /\b(?:\d[ -]*?){13,16}\b/g, mask: '[REDACTED_CARD]' },
];

function isCloudProvider(providerRow) {
  if (!providerRow) return false;
  if (providerRow.provider_type === 'ollama') return false;
  const url = String(providerRow.base_url || '').toLowerCase();
  if (url.includes('localhost') || url.includes('127.0.0.1') || url.includes('::1')) return false;
  return true;
}

function redactSecrets(text, includePii = false) {
  let clean = String(text || '');
  let redacted = false;
  for (const re of SECRET_PATTERNS) {
    if (re.test(clean)) {
      redacted = true;
      clean = clean.replace(re, '[REDACTED_SECRET]');
    }
    re.lastIndex = 0;
  }
  if (includePii) {
    for (const { re, mask } of PII_PATTERNS) {
      if (re.test(clean)) {
        redacted = true;
        clean = clean.replace(re, mask);
      }
      re.lastIndex = 0;
    }
  }
  return { text: clean, redacted };
}

function sanitizeMessages(messages, includePii = false) {
  let hadSecrets = false;
  const cleaned = messages.map((m) => {
    if (typeof m.content === 'string') {
      const { text, redacted } = redactSecrets(m.content, includePii);
      if (redacted) hadSecrets = true;
      return { ...m, content: text };
    }
    if (Array.isArray(m.content)) {
      const nextParts = m.content.map((p) => {
        if (p && p.type === 'text' && typeof p.text === 'string') {
          const { text, redacted } = redactSecrets(p.text, includePii);
          if (redacted) hadSecrets = true;
          return { ...p, text };
        }
        return p;
      });
      return { ...m, content: nextParts };
    }
    return m;
  });
  return { messages: cleaned, hadSecrets };
}

// Extract city name for weather queries (supports English & Hinglish)
function extractWeatherCity(query) {
  const text = String(query || '').trim();
  if (!/(weather|mausam|temperature|temp\b|forecast|barish|rain|climate|garmi|sardi|thand)/i.test(text)) {
    return null;
  }
  const patterns = [
    /(?:weather|mausam|temperature|temp|forecast)\s+(?:in|of|at|for)\s+([a-zA-Z\s]{2,30})/i,
    /([a-zA-Z]{3,25})\s+(?:ka|ki|ke|me|mein)?\s*(?:weather|mausam|temperature|temp|forecast)/i,
    /(?:aaj|today|now|current)\s+([a-zA-Z]{3,25})\s+(?:ka|ki|ke)?\s*(?:weather|mausam|temperature|temp)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cleaned = m[1]
        .replace(/\b(today|now|aaj|kal|kaisa|hai|kya|what|is|the|ka|ki|ke|mein|me|batao|btao)\b/gi, '')
        .trim();
      if (cleaned.length >= 2) return cleaned;
    }
  }
  return 'Noida';
}

async function fetchLiveWeather(city) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const cur = data?.current_condition?.[0];
    const today = data?.weather?.[0];
    const area = data?.nearest_area?.[0]?.areaName?.[0]?.value || city;
    if (!cur) return null;
    return {
      title: `Live Weather — ${area}`,
      url: `https://wttr.in/${encodeURIComponent(city)}`,
      snippet: `Current temperature: ${cur.temp_C}°C (feels like ${cur.FeelsLikeC}°C), Condition: ${cur.weatherDesc?.[0]?.value || 'N/A'}, Humidity: ${cur.humidity}%, Wind: ${cur.windspeedKmph} km/h. Today range: ${today?.mintempC ?? '?'}°C – ${today?.maxtempC ?? '?'}°C.`,
    };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function fetchWikipediaSearch(query, maxResults = 4) {
  const cleanQ = query
    .replace(/\b(aaj|kal|kaisa|kya|hai|batao|btao|ka|ki|ke|mein|me|what|is|the|who|won|tell|about)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanQ.length < 2) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQ)}&format=json&srlimit=${maxResults}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'VerveNovaPrivateAI/1.0' },
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const items = data?.query?.search || [];
    return items.map((it) => ({
      title: it.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(it.title).replace(/ /g, '_'))}`,
      snippet: String(it.snippet || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
    }));
  } catch {
    clearTimeout(timer);
    return [];
  }
}

function normalizeSearchQuery(rawQuery) {
  const now = new Date();
  const fmt = (d) =>
    d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const todayStr = fmt(now);
  const yest = new Date(now.getTime() - 86400000);
  const yestStr = fmt(yest);

  const original = String(rawQuery || '').trim();
  const isRecent = /(kal|aaj|yesterday|today|latest|recent|live|score|match|news|won|bnaye|banaye|mare|maare|abhi|current)/i.test(
    original
  );

  let q = original
    .replace(/\b(kal|yesterday)\b/gi, yestStr)
    .replace(/\b(aaj|today)\b/gi, todayStr)
    .replace(/\b(ne|ke|ka|ki|me|mein|aur|the|tha|thi|hai|hain|kya|kitne|kitna|kaisa|batao|btao|bnaye|banaye|mare|maare|hua|hue)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (/(run|score|match|cricket|virat|rohit|india|ipl|odi|t20|test)/i.test(original)) {
    q = `${q} cricket match scorecard`.trim();
  }

  return { query: q || original, isRecent };
}

async function fetchTavilySearch(query, maxResults = 5, deep = false, isRecent = false) {
  const apiKey = process.env.TAVILY_API_KEY || '';
  if (!apiKey) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const payload = {
      api_key: apiKey,
      query,
      search_depth: deep ? 'advanced' : 'basic',
      max_results: maxResults,
      include_answer: true,
    };
    if (isRecent) payload.time_range = 'week';

    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const out = [];
    if (data.answer) {
      out.push({
        title: 'Web Search Summary',
        url: data?.results?.[0]?.url || 'https://tavily.com',
        snippet: String(data.answer).trim(),
      });
    }
    for (const r of data.results || []) {
      if (r.url && r.title) {
        out.push({
          title: r.title,
          url: r.url,
          snippet: String(r.content || '').slice(0, 420).trim(),
        });
      }
    }
    return out.slice(0, maxResults + (data.answer ? 1 : 0));
  } catch {
    clearTimeout(timer);
    return [];
  }
}

async function fetchSerperSearch(query, maxResults = 5) {
  const apiKey = process.env.SERPER_API_KEY || '';
  if (!apiKey) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'X-API-KEY': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ q: query, num: maxResults, gl: 'in' }),
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const out = [];
    if (data.answerBox?.answer || data.answerBox?.snippet) {
      out.push({
        title: data.answerBox.title || 'Google Direct Answer',
        url: data.answerBox.link || 'https://google.com',
        snippet: data.answerBox.answer || data.answerBox.snippet,
      });
    }
    for (const r of data.organic || []) {
      if (r.link && r.title) {
        out.push({
          title: r.title,
          url: r.link,
          snippet: String(r.snippet || '').trim(),
        });
      }
    }
    return out.slice(0, maxResults);
  } catch {
    clearTimeout(timer);
    return [];
  }
}

// Privacy-safe live web search: Weather (wttr.in) -> Tavily -> Serper (Google) -> Wikipedia fallback
async function performWebSearch(rawQuery, maxResults = 5, deep = false) {
  const { text: cleanQuery } = redactSecrets(String(rawQuery || '').trim());
  const q = cleanQuery.replace(/\s+/g, ' ').slice(0, 200);
  if (!q || q.includes('[REDACTED_SECRET]')) return [];

  const results = [];

  // 1. Live weather via wttr.in (always exact & free)
  const city = extractWeatherCity(q);
  if (city) {
    const weather = await fetchLiveWeather(city);
    if (weather) results.push(weather);
  }

  const { query: searchQ, isRecent } = normalizeSearchQuery(q);

  // 2. Primary: Tavily AI Search (time-filtered for recent queries!)
  let tavily = await fetchTavilySearch(searchQ, maxResults, deep, isRecent);
  if (tavily.length === 0 && isRecent) {
    tavily = await fetchTavilySearch(searchQ, maxResults, deep, false);
  }
  if (tavily.length > 0) {
    return [...results, ...tavily].slice(0, deep ? 10 : maxResults + results.length);
  }

  // 3. Secondary: Serper (Real Google Search JSON API)
  const serper = await fetchSerperSearch(searchQ, maxResults);
  if (serper.length > 0) {
    return [...results, ...serper].slice(0, deep ? 10 : maxResults + results.length);
  }

  // 4. Fallback: Wikipedia API (only if both keys are absent/down)
  const wiki = await fetchWikipediaSearch(q, Math.max(2, maxResults - results.length));
  results.push(...wiki);

  return results.slice(0, maxResults);
}

async function performDeepSearch(query) {
  // Tavily advanced mode first for genuine deep research
  const primary = await performWebSearch(query, 8, true);
  const serperExtra = await fetchSerperSearch(query, 5);
  const seen = new Set();
  const merged = [];
  for (const item of [...primary, ...serperExtra]) {
    if (item.url && !seen.has(item.url)) {
      seen.add(item.url);
      merged.push(item);
    }
    if (merged.length >= 10) break;
  }
  return merged;
}

function shouldAutoWebSearch(message, companyDocsMatched) {
  if (companyDocsMatched) return false;
  const text = String(message || '').trim().toLowerCase();
  if (text.length < 8) return false;
  // Skip trivial greetings
  if (/^(hi|hii+|hello|hey|thanks|thank you|ok|okay|bye|good morning|good evening)[!.\s]*$/i.test(text)) {
    return false;
  }
  // Strong signals for live/current web lookup
  if (/(today|yesterday|latest|news|match|score|won|price|weather|current|2025|2026|2027|who is|release|update|stock|rate|live|near me|search|find)/i.test(text)) {
    return true;
  }
  // Any real factual question not covered by company docs
  return text.includes('?') || text.split(/\s+/).length >= 5;
}

async function checkOllamaStatus(baseUrl = 'http://localhost:11434') {
  const root = String(baseUrl).replace(/\/v1\/?$/, '').replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${root}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: false, models: [] };
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
    return { available: true, models };
  } catch {
    clearTimeout(timer);
    return { available: false, models: [] };
  }
}

async function getAvailableProviders(includeDisabled = false) {
  const rows = includeDisabled
    ? db.prepare('SELECT * FROM providers ORDER BY id ASC').all()
    : db.prepare('SELECT * FROM providers WHERE enabled = 1 ORDER BY id ASC').all();

  const ollamaStatusCache = new Map();
  const results = [];

  for (const row of rows) {
    const meta = PROVIDER_META[row.provider_type] || PROVIDER_META.openai_compat;
    const rawKey = decryptSecret(row.api_key_encrypted);
    let available = true;
    let statusNote = 'Configured';

    if (meta.requiresKey && !rawKey) {
      available = false;
      statusNote = 'API key missing';
    } else if (row.provider_type === 'ollama') {
      const key = row.base_url || meta.defaultBaseUrl;
      if (!ollamaStatusCache.has(key)) {
        ollamaStatusCache.set(key, await checkOllamaStatus(key));
      }
      const st = ollamaStatusCache.get(key);
      available = st.available;
      statusNote = st.available
        ? st.models.length
          ? `Online (${st.models.length} local model${st.models.length > 1 ? 's' : ''})`
          : 'Online'
        : 'Offline / not reachable';
    }

    if (!includeDisabled && !available) continue;

    results.push({
      ...row,
      provider_label: meta.label,
      available,
      status_note: statusNote,
      has_key: Boolean(rawKey),
    });
  }

  return results;
}

function getProviderBySlug(slug) {
  return db
    .prepare('SELECT * FROM providers WHERE model_slug = ? AND enabled = 1')
    .get(String(slug || ''));
}

async function testProviderConnection(row) {
  const rawKey = decryptSecret(row.api_key_encrypted);
  const meta = PROVIDER_META[row.provider_type] || PROVIDER_META.openai_compat;
  const baseUrl = String(row.base_url || meta.defaultBaseUrl).replace(/\/$/, '');

  if (row.provider_type === 'ollama') {
    const st = await checkOllamaStatus(baseUrl);
    return {
      ok: st.available,
      message: st.available
        ? `Ollama online. Detected models: ${st.models.join(', ') || 'none pulled yet'}`
        : `Cannot reach Ollama at ${baseUrl}. Start Ollama first.`,
    };
  }

  if (meta.requiresKey && !rawKey) {
    return { ok: false, message: 'No API key configured.' };
  }

  const headers = { 'Content-Type': 'application/json' };
  if (rawKey) headers.Authorization = `Bearer ${rawKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: row.upstream_model,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        max_tokens: 8,
        temperature: 0,
      }),
    });
    clearTimeout(timer);
    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, message: `HTTP ${res.status}: ${errText.slice(0, 200)}` };
    }
    return { ok: true, message: `Connected successfully (${row.upstream_model})` };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, message: err.message || 'Connection failed' };
  }
}

async function callUpstreamChat({ providerRow, messages, stream = false, temperature = 0.3, max_tokens, tools, tool_choice }) {
  const rawKey = decryptSecret(providerRow.api_key_encrypted);
  const meta = PROVIDER_META[providerRow.provider_type] || PROVIDER_META.openai_compat;
  const baseUrl = String(providerRow.base_url || meta.defaultBaseUrl).replace(/\/$/, '');

  if (meta.requiresKey && !rawKey) {
    throw new Error(`Provider "${providerRow.display_name}" has no API key configured.`);
  }

  const headers = { 'Content-Type': 'application/json' };
  if (rawKey) headers.Authorization = `Bearer ${rawKey}`;

  const body = {
    model: providerRow.upstream_model,
    messages,
    stream: Boolean(stream),
    temperature,
  };
  if (max_tokens) body.max_tokens = max_tokens;
  if (tools) body.tools = tools;
  if (tool_choice) body.tool_choice = tool_choice;

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`Upstream error (${res.status}): ${errText.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }

  return res;
}

function normalizeWord(w) {
  let s = w.toLowerCase();
  if (s.length > 5 && s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.length > 5 && s.endsWith('ing')) return s.slice(0, -3);
  if (s.length > 4 && s.endsWith('ed')) return s.slice(0, -2);
  if (s.length > 4 && s.endsWith('es')) return s.slice(0, -2);
  if (s.length > 4 && s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

function chunkText(text, maxLen = 1200, overlap = 180) {
  const clean = String(text || '').trim();
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + maxLen);
    if (end < clean.length) {
      const lastBreak = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf('. ', end));
      if (lastBreak > start + maxLen * 0.5) end = lastBreak + 1;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(start + 200, end - overlap);
  }
  return chunks.filter(Boolean);
}

function retrieveCompanyContext(query, userRole, userDepartment, limit = 3) {
  const allowedDepts =
    userRole === 'admin'
      ? null
      : ['all', String(userDepartment || 'general').toLowerCase()];

  const docs = db.prepare('SELECT id, title, category, department, content FROM knowledge_docs').all();
  const visible = allowedDepts
    ? docs.filter((d) => allowedDepts.includes(String(d.department).toLowerCase()))
    : docs;

  if (!visible.length) return [];

  const qLower = String(query || '').toLowerCase();
  const explicitCompanyCue = /(verve|nova|udyam|puneet|policy|confidential|onboarding|api key|vs code|roo code|cline|knowledge base|deployment|company|our |employee|internal)/i.test(qLower);

  const stopWords = new Set(['the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was', 'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now', 'old', 'see', 'two', 'way', 'who', 'boy', 'did', 'its', 'let', 'put', 'say', 'she', 'too', 'use', 'what', 'kya', 'hai', 'aaj', 'kal', 'kaisa', 'weather', 'mausam', 'noida', 'india', 'delhi', 'mumbai']);
  const rawTokens = qLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));
  const tokens = Array.from(new Set(rawTokens.map(normalizeWord)));

  if (!explicitCompanyCue && tokens.length === 0) return [];

  // Expand documents into chunks and compute IDF-weighted + title-boosted scores
  const candidates = [];
  for (const d of visible) {
    const chunks = chunkText(d.content, 1200, 180);
    for (let idx = 0; idx < chunks.length; idx++) {
      candidates.push({ doc: d, chunk: chunks[idx], chunkIdx: idx });
    }
  }

  const docFreq = new Map();
  for (const t of tokens) {
    let df = 0;
    for (const c of candidates) {
      const hay = `${c.doc.title} ${c.doc.category} ${c.chunk}`.toLowerCase();
      if (hay.includes(t)) df += 1;
    }
    docFreq.set(t, df);
  }

  const scored = candidates.map((c) => {
    const titleLower = `${c.doc.title} ${c.doc.category}`.toLowerCase();
    const hay = `${titleLower} ${c.chunk.toLowerCase()}`;
    let uniqueMatches = 0;
    let score = 0;
    for (const t of tokens) {
      if (hay.includes(t)) {
        uniqueMatches += 1;
        const idf = Math.log(1 + candidates.length / (1 + (docFreq.get(t) || 0)));
        const tf = Math.min(4, hay.split(t).length - 1);
        const titleBoost = titleLower.includes(t) ? 2.0 : 1.0;
        score += tf * idf * titleBoost;
      }
    }
    // Bonus for consecutive 2-word phrase match
    for (let i = 0; i < rawTokens.length - 1; i++) {
      const phrase = `${rawTokens[i]} ${rawTokens[i + 1]}`;
      if (hay.includes(phrase)) score += 2.5;
    }
    return { ...c, score, uniqueMatches };
  });

  scored.sort((a, b) => b.score - a.score);
  const filtered = scored.filter((s) => (explicitCompanyCue ? s.score > 0 : s.uniqueMatches >= 2 || s.score >= 3.2));

  // Deduplicate by doc id (keep best 1-2 chunks per doc, up to limit total)
  const out = [];
  const perDocCount = new Map();
  for (const item of filtered) {
    const count = perDocCount.get(item.doc.id) || 0;
    if (count >= 2) continue;
    perDocCount.set(item.doc.id, count + 1);
    out.push({
      id: item.doc.id,
      title: item.doc.title,
      category: item.doc.category,
      department: item.doc.department,
      content: item.chunk,
    });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = {
  PROVIDER_META,
  isCloudProvider,
  redactSecrets,
  sanitizeMessages,
  performWebSearch,
  performDeepSearch,
  shouldAutoWebSearch,
  checkOllamaStatus,
  getAvailableProviders,
  getProviderBySlug,
  testProviderConnection,
  callUpstreamChat,
  retrieveCompanyContext,
};
