import React, { useEffect, useRef, useState } from 'react';
import {
  MessageSquare,
  KeyRound,
  Code2,
  BookOpen,
  LayoutDashboard,
  Users,
  Cpu,
  ShieldCheck,
  LogOut,
  Plus,
  Send,
  Trash2,
  Copy,
  Check,
  RefreshCw,
  X,
  Lock,
  Pencil,
  Ban,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  ArrowRight,
  Upload,
  Download,
  Database,
} from 'lucide-react';
import { apiFetch, getToken, setToken, formatNumber, formatDate } from './api';
import ChatWorkspace from './ChatWorkspace';

const DEPARTMENTS = ['general', 'engineering', 'sales', 'hr', 'finance', 'operations', 'leadership'];

function CopyButton({ text, label = 'Copy', size = 'sm' }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };
  return (
    <button className={`btn ${size === 'sm' ? 'btn-sm' : ''}`} onClick={handleCopy} type="button">
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? 'Copied' : label}
    </button>
  );
}

// Render simple markdown-style code fences cleanly without extra deps
function MessageBody({ content }) {
  const parts = String(content || '').split(/(```[\s\S]*?```)/g);
  return (
    <div>
      {parts.map((part, idx) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3).replace(/^[a-zA-Z0-9_-]+\n/, '');
          return (
            <pre key={idx}>
              <code>{inner}</code>
            </pre>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </div>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">{title}</h3>
          <button className="btn-icon" onClick={onClose} type="button">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ============================================================
// LOGIN SCREEN
// ============================================================
function LoginScreen({ onLogin }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setToken(data.token);
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="vnt-login-page">
      <div className="vnt-login-card">
        <div className="vnt-login-brand">
          <img src="/vnt-logo.png" alt="Verve Nova Technologies" className="vnt-login-logo" />
          <div className="vnt-login-brand-text">
            <strong>Verve Nova Technologies</strong>
            <span>Private Enterprise AI</span>
          </div>
        </div>

        <h1 className="vnt-login-title">
          Welcome <span className="vnt-name-grad">back</span>
        </h1>
        <p className="vnt-login-sub">
          Sign in with your organization credentials to access your private AI workspace.
        </p>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>Work Email / Employee ID</label>
            <input
              className="input vnt-login-input"
              type="email"
              required
              autoFocus
              placeholder="name@vervenovatech.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Password</label>
            <div className="vnt-pw-wrap">
              <input
                className="input vnt-login-input"
                type={showPassword ? 'text' : 'password'}
                required
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="vnt-pw-eye"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
          <button
            className="btn btn-primary vnt-login-btn"
            disabled={loading}
            type="submit"
          >
            {loading ? 'Signing in…' : 'Sign in to workspace'}
            {!loading && <ArrowRight size={15} />}
          </button>
        </form>

        <div className="vnt-login-foot">
          <span>Encrypted Gateway</span>
          <span>Noida, India</span>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// EMPLOYEE: CHAT WORKSPACE
// ============================================================
function ChatView({ models }) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [useCompanyContext, setUseCompanyContext] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [lastSources, setLastSources] = useState([]);
  const [redactedWarn, setRedactedWarn] = useState(false);
  const endRef = useRef(null);

  useEffect(() => {
    if (models.length && !selectedModel) {
      setSelectedModel(models[0].model_slug);
    }
  }, [models, selectedModel]);

  const loadConversations = async () => {
    const data = await apiFetch('/api/conversations');
    setConversations(data.conversations || []);
  };

  useEffect(() => {
    loadConversations().catch(() => {});
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const openConversation = async (id) => {
    setError('');
    setLastSources([]);
    setRedactedWarn(false);
    const data = await apiFetch(`/api/conversations/${id}/messages`);
    setActiveId(id);
    setMessages(data.messages || []);
    if (data.conversation?.model_slug && models.some((m) => m.model_slug === data.conversation.model_slug)) {
      setSelectedModel(data.conversation.model_slug);
    }
  };

  const startNewChat = () => {
    setActiveId(null);
    setMessages([]);
    setLastSources([]);
    setRedactedWarn(false);
    setError('');
  };

  const deleteConversation = async (e, id) => {
    e.stopPropagation();
    await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (activeId === id) startNewChat();
    loadConversations();
  };

  const STARTERS = [
    {
      title: 'Company Overview',
      sub: 'Summarize Verve Nova Technologies offerings & deployment tiers',
      prompt: 'Give a crisp summary of Verve Nova Technologies and our 3 private AI deployment options.',
    },
    {
      title: 'Client Pitch Email',
      sub: 'Draft a short outreach email for an IT or CA firm',
      prompt: 'Write a short, executive cold email pitching our Private Enterprise AI Workspace to a mid-size Indian software agency.',
    },
    {
      title: 'Security Policy Check',
      sub: 'Review API key & confidential data rules',
      prompt: 'What are our internal confidentiality and API key rules for employees?',
    },
    {
      title: 'VS Code Agentic Setup',
      sub: 'Steps for Roo Code / Cline integration',
      prompt: 'Explain in 4 simple steps how a developer connects VS Code (Roo Code/Cline) to our private gateway.',
    },
  ];

  const sendMessage = async (e, overrideText) => {
    e?.preventDefault();
    const text = String(overrideText ?? input).trim();
    if (!text || sending || !selectedModel) return;

    setInput('');
    setError('');
    setRedactedWarn(false);
    setSending(true);
    setMessages((prev) => [...prev, { id: `tmp-${Date.now()}`, role: 'user', content: text }]);

    try {
      const data = await apiFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          conversation_id: activeId,
          model_slug: selectedModel,
          message: text,
          useCompanyContext,
        }),
      });
      setActiveId(data.conversation_id);
      setLastSources(data.sources || []);
      setRedactedWarn(Boolean(data.redacted_secret));
      setMessages((prev) => [
        ...prev,
        { id: `srv-${Date.now()}`, role: 'assistant', content: data.reply, model_slug: selectedModel },
      ]);
      loadConversations();
    } catch (err) {
      setError(err.message);
      setMessages((prev) => prev.slice(0, -1));
      setInput(text);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-layout">
      <div className="chat-history">
        <button className="btn btn-dark" style={{ width: '100%' }} onClick={startNewChat} type="button">
          <Plus size={14} /> New chat
        </button>
        <div className="chat-list">
          {conversations.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '14px 8px' }}>
              No conversations yet.
            </div>
          ) : (
            conversations.map((c) => (
              <div
                key={c.id}
                className={`chat-item ${activeId === c.id ? 'active' : ''}`}
                onClick={() => openConversation(c.id)}
                role="button"
                tabIndex={0}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.title}
                </span>
                <button
                  className="btn-icon"
                  style={{ padding: 3 }}
                  onClick={(e) => deleteConversation(e, c.id)}
                  title="Delete chat"
                  type="button"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="chat-main">
        <div className="chat-toolbar">
          <div className="row-gap">
            <select
              className="select"
              style={{ width: 'auto', padding: '5px 10px', fontSize: 12.5, fontWeight: 500 }}
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              disabled={models.length === 0}
            >
              {models.map((m) => (
                <option key={m.model_slug} value={m.model_slug}>
                  {m.display_name} · {m.provider_label}
                </option>
              ))}
            </select>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
                fontSize: 12,
                color: 'var(--text-secondary)',
              }}
            >
              <input
                type="checkbox"
                checked={useCompanyContext}
                onChange={(e) => setUseCompanyContext(e.target.checked)}
              />
              Verve Nova Knowledge
            </label>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Secret redaction active</span>
        </div>

        <div className="chat-messages">
          <div className="chat-messages-inner">
            {models.length === 0 ? (
              <div className="alert alert-error">
                No AI providers are currently live. Please contact your administrator to configure a provider in{' '}
                <strong>Providers &amp; Models</strong>.
              </div>
            ) : messages.length === 0 ? (
              <div className="empty-state" style={{ paddingTop: 48 }}>
                <div className="brand-mark lg" style={{ margin: '0 auto 14px' }}>
                  <img src="/vnt-logo.png" alt="Verve Nova Technologies" />
                </div>
                <h3 style={{ fontSize: 18, fontWeight: 600 }}>Verve Nova Private AI</h3>
                <p style={{ maxWidth: 460, margin: '0 auto', fontSize: 13 }}>
                  Private workspace for Verve Nova Technologies. Grounded in your authorized internal docs
                  with zero public model training.
                </p>
                <div className="starter-grid">
                  {STARTERS.map((s) => (
                    <button
                      key={s.title}
                      className="starter-card"
                      type="button"
                      onClick={() => sendMessage(null, s.prompt)}
                    >
                      <div className="starter-title">{s.title}</div>
                      <div className="starter-sub">{s.sub}</div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className={`msg ${m.role}`}>
                  <div className="msg-meta-row">
                    <div className="msg-role">
                      {m.role === 'user' ? 'You' : `Verve Nova AI${m.model_slug ? ` · ${m.model_slug}` : ''}`}
                    </div>
                    {m.role === 'assistant' && <CopyButton text={m.content} label="Copy" />}
                  </div>
                  <div className="msg-bubble">
                    <MessageBody content={m.content} />
                  </div>
                </div>
              ))
            )}

            {sending && (
              <div className="msg assistant">
                <div className="msg-role">Verve Nova AI</div>
                <div className="msg-bubble" style={{ color: 'var(--text-muted)' }}>
                  Generating response…
                </div>
              </div>
            )}

            {redactedWarn && (
              <div className="alert alert-info" style={{ margin: 0 }}>
                Security guard: Potential API key/secret detected in your prompt and automatically redacted
                before leaving this server.
              </div>
            )}

            {lastSources.length > 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Company context used:{' '}
                {lastSources.map((s) => (
                  <span key={s.id} className="badge" style={{ marginRight: 6 }}>
                    {s.title}
                  </span>
                ))}
              </div>
            )}

            {error && <div className="alert alert-error">{error}</div>}
            <div ref={endRef} />
          </div>
        </div>

        <div className="chat-composer">
          <div className="chat-composer-inner">
            <form className="composer-box" onSubmit={sendMessage}>
              <textarea
                placeholder="Ask anything — grounded in Verve Nova Technologies policies & docs…"
                value={input}
                rows={1}
                disabled={models.length === 0}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
              />
              <button
                className="btn btn-primary btn-sm"
                type="submit"
                disabled={sending || !input.trim() || models.length === 0}
              >
                <Send size={13} /> Send
              </button>
            </form>
            <div className="composer-meta">
              <span>Press Enter to send · Shift+Enter for new line</span>
              <span>Grounded in Verve Nova Technologies policies</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// EMPLOYEE: MY API KEYS (MAX 2)
// ============================================================
function MyKeysView() {
  const [keys, setKeys] = useState([]);
  const [maxKeys, setMaxKeys] = useState(2);
  const [activeCount, setActiveCount] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [createdKey, setCreatedKey] = useState(null);
  const [error, setError] = useState('');
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameVal, setRenameVal] = useState('');

  const load = async () => {
    const data = await apiFetch('/api/keys');
    setKeys(data.keys || []);
    setMaxKeys(data.maxKeys || 2);
    setActiveCount(data.activeCount || 0);
  };

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const data = await apiFetch('/api/keys', {
        method: 'POST',
        body: JSON.stringify({ name: keyName }),
      });
      setCreatedKey(data);
      setShowCreate(false);
      setKeyName('');
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRename = async (e) => {
    e.preventDefault();
    setError('');
    await apiFetch(`/api/keys/${renameTarget.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: renameVal }),
    });
    setRenameTarget(null);
    load();
  };

  const handleRevoke = async (id) => {
    if (!window.confirm('Revoke this API key? Any connected VS Code setup will stop working immediately.')) return;
    await apiFetch(`/api/keys/${id}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">My Personal API Keys</h2>
              <p className="card-desc">
                Connect VS Code (Cline / Continue). Limit: <strong>{activeCount} / {maxKeys}</strong>{' '}
                active keys per employee.
              </p>
            </div>
            <button
              className="btn btn-primary"
              disabled={activeCount >= maxKeys}
              onClick={() => {
                setError('');
                setShowCreate(true);
              }}
              type="button"
            >
              <Plus size={14} /> Create API Key
            </button>
          </div>

          {error && <div className="alert alert-error">{error}</div>}
          {activeCount >= maxKeys && (
            <div className="alert alert-info">
              You have reached the maximum of {maxKeys} active keys. Revoke an existing key to issue a new one.
            </div>
          )}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Key</th>
                  <th>Status</th>
                  <th>Requests</th>
                  <th>Tokens</th>
                  <th>Last Used</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {keys.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 28 }}>
                      No API keys yet. Click <strong>Create API Key</strong> to connect VS Code.
                    </td>
                  </tr>
                ) : (
                  keys.map((k) => (
                    <tr key={k.id}>
                      <td style={{ fontWeight: 500 }}>{k.name}</td>
                      <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {k.key_prefix}
                      </td>
                      <td>
                        <span className={`badge ${k.active ? 'badge-success' : 'badge-danger'}`}>
                          <span className="dot" /> {k.active ? 'Active' : 'Revoked'}
                        </span>
                      </td>
                      <td>{formatNumber(k.request_count)}</td>
                      <td>{formatNumber(k.total_tokens)}</td>
                      <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{formatDate(k.last_used_at)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {k.active ? (
                          <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                            <button
                              className="btn btn-sm"
                              onClick={() => {
                                setRenameTarget(k);
                                setRenameVal(k.name);
                              }}
                              type="button"
                            >
                              <Pencil size={12} /> Rename
                            </button>
                            <button
                              className="btn btn-sm btn-danger"
                              onClick={() => handleRevoke(k.id)}
                              type="button"
                            >
                              Revoke
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {showCreate && (
          <Modal title="Create Personal API Key" onClose={() => setShowCreate(false)}>
            <form onSubmit={handleCreate}>
              <div className="field">
                <label>Key Name (e.g., Work Laptop VS Code)</label>
                <input
                  className="input"
                  required
                  autoFocus
                  placeholder="VS Code - Main Laptop"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                />
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>
                All requests made with this key are logged with your name and token usage for security audit.
              </p>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setShowCreate(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Generate Key
                </button>
              </div>
            </form>
          </Modal>
        )}

        {renameTarget && (
          <Modal title="Rename API Key" onClose={() => setRenameTarget(null)}>
            <form onSubmit={handleRename}>
              <div className="field">
                <label>New Name</label>
                <input
                  className="input"
                  required
                  autoFocus
                  value={renameVal}
                  onChange={(e) => setRenameVal(e.target.value)}
                />
              </div>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setRenameTarget(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Save
                </button>
              </div>
            </form>
          </Modal>
        )}

        {createdKey && (
          <Modal title="Save Your API Key" onClose={() => setCreatedKey(null)}>
            <div className="alert alert-info">
              Copy this key now. For security reasons, it will <strong>not</strong> be shown again.
            </div>
            <div className="secret-box mono">
              <span>{createdKey.plain_key}</span>
              <CopyButton text={createdKey.plain_key} />
            </div>
            <div className="modal-actions">
              <button className="btn btn-dark" type="button" onClick={() => setCreatedKey(null)}>
                Done
              </button>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}

// ============================================================
// EMPLOYEE: VS CODE SETUP
// ============================================================
function VsCodeView({ models }) {
  const baseUrl = `${window.location.origin}/v1`;
  const preferredModel =
    models.find((m) => m.model_slug === 'verve-nova-fast') ||
    models.find((m) => m.model_slug === 'verve-nova-gemini') ||
    models[0];
  const firstModel = preferredModel?.model_slug || 'no-live-model';

  const continueYaml = `name: Verve Nova Private AI
version: 1.0.0
schema: v1

models:
  - name: Verve Nova (${firstModel})
    provider: openai
    model: ${firstModel}
    apiBase: ${baseUrl}
    apiKey: <PASTE_YOUR_VN_KEY>
    roles:
      - chat
      - edit
      - apply`;

  return (
    <div className="content">
      <div className="content-narrow" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Step-by-Step: Connect VS Code (Agentic Coding)</h2>
              <p className="card-desc">
                Follow these 5 steps to enable private AI coding with multi-file editing, debugging, and terminal support.
              </p>
            </div>
          </div>

          <div className="setup-steps">
            <div className="setup-step">
              <div className="setup-num">1</div>
              <div className="setup-body">
                <div className="setup-title">Install Visual Studio Code (if not installed)</div>
                <p className="setup-desc">
                  Download and install the official free editor for Windows, macOS, or Linux:
                </p>
                <a
                  className="btn btn-sm"
                  href="https://code.visualstudio.com/download"
                  target="_blank"
                  rel="noreferrer"
                >
                  Download VS Code ↗
                </a>
              </div>
            </div>

            <div className="setup-step">
              <div className="setup-num">2</div>
              <div className="setup-body">
                <div className="setup-title">Create your personal API key</div>
                <p className="setup-desc">
                  Go to the <strong>My API Keys</strong> tab in the left sidebar → click <strong>Create API Key</strong> → copy your key (starts with <code className="mono">vn-</code>). Max 2 active keys per employee.
                </p>
              </div>
            </div>

            <div className="setup-step">
              <div className="setup-num">3</div>
              <div className="setup-body">
                <div className="setup-title">Install Cline Extension inside VS Code</div>
                <p className="setup-desc">
                  Open VS Code → click the <strong>Extensions icon</strong> (left bar, or press <code className="mono">Ctrl+Shift+X</code>) → install <strong>Cline</strong> (recommended) or <strong>Continue</strong>:
                </p>
                <div className="row-gap" style={{ marginTop: 8 }}>
                  <a
                    className="btn btn-sm"
                    href="https://marketplace.visualstudio.com/items?itemName=saoudrizwan.claude-dev"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Cline (Recommended) ↗
                  </a>
                  <a
                    className="btn btn-sm"
                    href="https://marketplace.visualstudio.com/items?itemName=Continue.continue"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Continue ↗
                  </a>
                </div>
              </div>
            </div>

            <div className="setup-step">
              <div className="setup-num">4</div>
              <div className="setup-body">
                <div className="setup-title">Configure Cline (Welcome Screen)</div>
                <p className="setup-desc">
                  Open the <strong>Cline</strong> icon in VS Code&apos;s left sidebar. On the <em>Welcome to Cline</em> screen (or via the Settings gear icon), fill these <strong>4 exact fields</strong>:
                </p>
                <div className="kv-box" style={{ marginTop: 10 }}>
                  <div className="kv-row">
                    <span>1. API Provider</span>
                    <span style={{ color: '#141413' }}>
                      Change <code className="mono">OpenRouter</code> → <code className="mono">OpenAI Compatible</code>
                    </span>
                  </div>
                  <div className="kv-row">
                    <span>2. Base URL</span>
                    <div className="row-gap">
                      <code className="mono">{baseUrl}</code>
                      <CopyButton text={baseUrl} label="Copy" />
                    </div>
                  </div>
                  <div className="kv-row">
                    <span>3. API Key</span>
                    <span className="muted-meta">Paste your personal vn-... key from My API Keys</span>
                  </div>
                  <div className="kv-row">
                    <span>4. Model ID</span>
                    <div className="row-gap">
                      <code className="mono">{firstModel}</code>
                      <CopyButton text={firstModel} label="Copy" />
                    </div>
                  </div>
                </div>
                <p className="setup-desc" style={{ marginTop: 8 }}>
                  <strong>Which Model ID?</strong>{' '}
                  <code className="mono">verve-nova-fast</code> (Groq 120B — best coding &amp; reasoning) ·{' '}
                  <code className="mono">verve-nova-qwen</code> (Qwen 27B — fast) ·{' '}
                  <code className="mono">verve-nova-gemini</code> (Gemini Flash — multimodal) ·{' '}
                  <code className="mono">verve-nova-local</code> (offline Docker 1.5B).
                </p>
              </div>
            </div>

            <div className="setup-step">
              <div className="setup-num">5</div>
              <div className="setup-body">
                <div className="setup-title">Click &ldquo;Continue&rdquo; &amp; run your first coding task</div>
                <p className="setup-desc">
                  Click the blue <strong>Continue</strong> (or <strong>Save / Done</strong>) button in Cline. Test it by typing:{' '}
                  <code className="mono">Create a modern responsive portfolio index.html</code>.
                </p>
                <p className="setup-desc">
                  <strong>Safety rule:</strong> Always work on a Git feature branch and keep manual approval ON for terminal commands that delete files or touch databases. Every request stays routed through Verve Nova&apos;s private gateway with secret redaction &amp; usage tracking.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Available Model IDs</h2>
              <p className="card-desc">Switch to any active model below inside your VS Code extension.</p>
            </div>
          </div>
          {models.length === 0 ? (
            <div className="alert alert-error">No active models currently available.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Display Name</th>
                    <th>Model ID (Use in VS Code)</th>
                    <th>Provider</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m) => (
                    <tr key={m.model_slug}>
                      <td style={{ fontWeight: 500 }}>{m.display_name}</td>
                      <td>
                        <div className="row-gap">
                          <code className="mono">{m.model_slug}</code>
                          <CopyButton text={m.model_slug} label="Copy ID" />
                        </div>
                      </td>
                      <td>
                        <span className="status-inline">
                          <span className={`status-dot ${m.provider_type === 'ollama' || m.provider_type === 'openai_compat' ? 'local' : 'active'}`} />
                          {m.provider_label}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h3 className="card-title">Using Continue Extension? (`config.yaml` Snippet)</h3>
              <p className="card-desc">Paste this inside Continue&apos;s <code className="mono">config.yaml</code> and replace the API key placeholder.</p>
            </div>
            <CopyButton text={continueYaml} label="Copy YAML" />
          </div>
          <pre className="code-block mono" style={{ margin: 0 }}>
            {continueYaml}
          </pre>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// KNOWLEDGE BASE (READ FOR EMPLOYEE, FULL CRUD FOR ADMIN)
// ============================================================
function KnowledgeBaseView({ isAdmin }) {
  const [docs, setDocs] = useState([]);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [monthlyLimit, setMonthlyLimit] = useState('2000000');
  const [maskPii, setMaskPii] = useState(true);
  const [backups, setBackups] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');
  const [promptSaved, setPromptSaved] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ title: '', category: 'company', department: 'all', content: '' });
  const docFileRef = useRef(null);

  const load = async () => {
    const data = await apiFetch('/api/docs');
    setDocs(data.docs || []);
    if (isAdmin) {
      const [s, b] = await Promise.all([
        apiFetch('/api/admin/settings'),
        apiFetch('/api/admin/backups').catch(() => ({ backups: [] })),
      ]);
      setSystemPrompt(s.company_system_prompt || '');
      setMonthlyLimit(String(s.default_monthly_token_limit ?? 2000000));
      setMaskPii(s.mask_pii_on_cloud !== false);
      setBackups(b.backups || []);
    }
  };

  useEffect(() => {
    load().catch(() => {});
  }, [isAdmin]);

  const savePrompt = async () => {
    await apiFetch('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        company_system_prompt: systemPrompt,
        default_monthly_token_limit: Number(monthlyLimit) || 0,
        mask_pii_on_cloud: maskPii,
      }),
    });
    setPromptSaved(true);
    setTimeout(() => setPromptSaved(false), 2000);
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadMsg('');
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch('/api/admin/docs/upload', {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          fileBase64: dataUrl,
          department: 'all',
          category: 'uploaded',
        }),
      });
      setUploadMsg(`Uploaded "${res.title}" (${formatNumber(res.chars)} chars indexed)`);
      load();
    } catch (err) {
      setUploadMsg(err.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const triggerBackup = async () => {
    try {
      await apiFetch('/api/admin/backups', { method: 'POST' });
      load();
    } catch (err) {
      setUploadMsg(err.message || 'Backup failed');
    }
  };

  const downloadBackup = async (filename) => {
    const token = getToken();
    const res = await fetch(`/api/admin/backups/${encodeURIComponent(filename)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const openNew = () => {
    setForm({ title: '', category: 'company', department: 'all', content: '' });
    setEditing('new');
  };

  const openEdit = (doc) => {
    setForm({ title: doc.title, category: doc.category, department: doc.department, content: doc.content });
    setEditing(doc.id);
  };

  const saveDoc = async (e) => {
    e.preventDefault();
    if (editing === 'new') {
      await apiFetch('/api/admin/docs', { method: 'POST', body: JSON.stringify(form) });
    } else {
      await apiFetch(`/api/admin/docs/${editing}`, { method: 'PUT', body: JSON.stringify(form) });
    }
    setEditing(null);
    load();
  };

  const deleteDoc = async (id) => {
    if (!window.confirm('Delete this knowledge document?')) return;
    await apiFetch(`/api/admin/docs/${id}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="content">
      <div className="content-narrow" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {isAdmin && (
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Verve Nova AI Identity &amp; System Instructions</h2>
                <p className="card-desc">
                  Grounds every chat and VS Code session on Verve Nova Technologies rules and confidentiality.
                </p>
              </div>
              <button className="btn btn-primary btn-sm" onClick={savePrompt} type="button">
                {promptSaved ? <Check size={13} /> : null}
                {promptSaved ? 'Saved' : 'Save Instructions'}
              </button>
            </div>
            <textarea
              className="textarea mono"
              style={{ minHeight: 130, fontSize: 12.5 }}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
            />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
                marginTop: 14,
                paddingTop: 14,
                borderTop: '1px solid var(--border)',
              }}
            >
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                  Default Monthly Token Limit (0 = Unlimited)
                </label>
                <input
                  className="input"
                  type="number"
                  min="0"
                  step="50000"
                  value={monthlyLimit}
                  onChange={(e) => setMonthlyLimit(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 20 }}>
                <input
                  id="mask-pii-toggle"
                  type="checkbox"
                  checked={maskPii}
                  onChange={(e) => setMaskPii(e.target.checked)}
                />
                <label htmlFor="mask-pii-toggle" style={{ fontSize: 12.5, fontWeight: 500, cursor: 'pointer' }}>
                  Mask PII (Aadhaar, PAN, Cards) before Cloud APIs
                </label>
              </div>
            </div>
          </div>
        )}

        {isAdmin && (
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Encrypted Database Backups</h2>
                <p className="card-desc">
                  Automated daily SQLite snapshots (last 7 retained) to prevent data loss.
                </p>
              </div>
              <button className="btn btn-sm" onClick={triggerBackup} type="button">
                <Database size={13} /> Backup Now
              </button>
            </div>
            {backups.length === 0 ? (
              <p style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>No backups yet.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {backups.slice(0, 5).map((b) => (
                  <div
                    key={b.filename}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      fontSize: 12.5,
                    }}
                  >
                    <span className="mono">{b.filename}</span>
                    <div className="row-gap">
                      <span style={{ color: 'var(--text-muted)' }}>{Math.round(b.size / 1024)} KB</span>
                      <button className="btn btn-sm" onClick={() => downloadBackup(b.filename)} type="button">
                        <Download size={12} /> Download
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Company Knowledge Base (RAG)</h2>
              <p className="card-desc">
                {isAdmin
                  ? 'Manage Verve Nova Technologies internal docs with department-level access control.'
                  : 'Authorized Verve Nova Technologies documents available for your department.'}
              </p>
            </div>
            {isAdmin ? (
              <div className="row-gap">
                <input
                  ref={docFileRef}
                  type="file"
                  accept=".pdf,.txt,.md,.csv,.json"
                  style={{ display: 'none' }}
                  onChange={handleFileUpload}
                />
                <button
                  className="btn"
                  onClick={() => docFileRef.current?.click()}
                  disabled={uploading}
                  type="button"
                >
                  <Upload size={14} /> {uploading ? 'Indexing…' : 'Upload PDF / Doc'}
                </button>
                <button className="btn btn-primary" onClick={openNew} type="button">
                  <Plus size={14} /> Add Document
                </button>
              </div>
            ) : (
              <span className="badge">
                <Lock size={11} /> Read-only · Admin Managed
              </span>
            )}
          </div>

          {uploadMsg && (
            <div className="alert" style={{ marginBottom: 12, fontSize: 12.5 }}>
              {uploadMsg}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {docs.map((d) => (
              <div
                key={d.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  padding: 16,
                  background: 'var(--bg)',
                }}
              >
                <div className="card-header" style={{ marginBottom: 8 }}>
                  <div className="row-gap">
                    <strong style={{ fontSize: 14 }}>{d.title}</strong>
                    <span className="badge badge-accent">{d.category}</span>
                    <span className="badge">Dept: {d.department}</span>
                  </div>
                  {isAdmin && (
                    <div className="row-gap">
                      <button className="btn btn-sm" onClick={() => openEdit(d)} type="button">
                        <Pencil size={12} /> Edit
                      </button>
                      <button className="btn btn-sm btn-danger" onClick={() => deleteDoc(d.id)} type="button">
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>
                  {d.content}
                </div>
              </div>
            ))}
          </div>
        </div>

        {editing && (
          <Modal
            title={editing === 'new' ? 'Add Knowledge Document' : 'Edit Knowledge Document'}
            onClose={() => setEditing(null)}
          >
            <form onSubmit={saveDoc}>
              <div className="field">
                <label>Title</label>
                <input
                  className="input"
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Category</label>
                  <input
                    className="input"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Allowed Department</label>
                  <select
                    className="select"
                    value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })}
                  >
                    <option value="all">all (Everyone)</option>
                    {DEPARTMENTS.map((dep) => (
                      <option key={dep} value={dep}>
                        {dep}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label>Content</label>
                <textarea
                  className="textarea"
                  style={{ minHeight: 150 }}
                  required
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                />
              </div>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setEditing(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Save Document
                </button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    </div>
  );
}

// ============================================================
// ADMIN: OVERVIEW
// ============================================================
export function VntLoader({ label = 'Loading…', full = false, compact = false }) {
  return (
    <div className={`vnt-loader ${full ? 'vnt-loader-full' : ''} ${compact ? 'vnt-loader-compact' : ''}`}>
      <img src="/vnt-logo.png" alt="Verve Nova" className="vnt-fade-logo" />
      {label && <span className="vnt-loader-label">{label}</span>}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="content">
      <div className="content-narrow">
        <div className="kpi-grid">
          {[1, 2, 3, 4].map((i) => (
            <div className="kpi-card" key={i}>
              <div className="vnt-skel" style={{ width: '42%', height: 12, marginBottom: 12 }} />
              <div className="vnt-skel" style={{ width: '58%', height: 28, marginBottom: 8 }} />
              <div className="vnt-skel" style={{ width: '70%', height: 11 }} />
            </div>
          ))}
        </div>
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="vnt-skel" style={{ width: 160, height: 15, marginBottom: 16 }} />
          <div className="overview-providers-grid">
            {[1, 2, 3, 4].map((i) => (
              <div className="vnt-skel" key={i} style={{ width: '100%', height: 58, borderRadius: 10 }} />
            ))}
          </div>
        </div>
        <div className="card">
          <div className="vnt-skel" style={{ width: 150, height: 15, marginBottom: 14 }} />
          {[1, 2, 3].map((i) => (
            <div className="vnt-skel" key={i} style={{ width: '100%', height: 42, marginBottom: 8, borderRadius: 8 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function AdminOverview() {
  const [data, setData] = useState(null);

  useEffect(() => {
    apiFetch('/api/admin/overview').then(setData).catch(() => {});
  }, []);

  if (!data) {
    return <OverviewSkeleton />;
  }

  const { kpis, liveProviders, byUser } = data;

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">Employees</div>
            <div className="kpi-value">{kpis.activeEmployees}</div>
            <div className="kpi-sub">{kpis.employeeCount} total accounts</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Active API Keys</div>
            <div className="kpi-value">{kpis.activeKeys}</div>
            <div className="kpi-sub">Max 2 per employee</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Total Requests</div>
            <div className="kpi-value">{formatNumber(kpis.totalRequests)}</div>
            <div className="kpi-sub">Portal Chat + VS Code</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Total Tokens</div>
            <div className="kpi-value">{formatNumber(kpis.totalTokens)}</div>
            <div className="kpi-sub">{kpis.liveModels} live models online</div>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 18 }}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Connected Models</h2>
              <p className="card-desc">Active providers currently serving Portal Chat and VS Code.</p>
            </div>
            <span className="muted-meta">{liveProviders.length} active</span>
          </div>
          {liveProviders.length === 0 ? (
            <div className="alert alert-error">No active providers connected.</div>
          ) : (
            <div className="overview-providers-grid">
              {liveProviders.map((p) => (
                <div key={p.id} className="mini-provider-tile">
                  <div className="mini-provider-left">
                    <span className="status-dot active" />
                    <div style={{ minWidth: 0 }}>
                      <div className="mini-provider-name">{p.display_name}</div>
                      <div className="mini-provider-sub">{p.provider_label}</div>
                    </div>
                  </div>
                  <code className="mono slug-pill">{p.model_slug}</code>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Usage by Employee</h2>
              <p className="card-desc">Combined token &amp; request usage from Web Chat and VS Code API keys.</p>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Role</th>
                  <th>Active Keys</th>
                  <th>Requests</th>
                  <th>Tokens Used</th>
                </tr>
              </thead>
              <tbody>
                {byUser.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{u.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{u.email}</div>
                    </td>
                    <td style={{ textTransform: 'capitalize' }}>{u.department}</td>
                    <td>
                      <span className={`badge ${u.role === 'admin' ? 'badge-accent' : ''}`}>{u.role}</span>
                    </td>
                    <td>{u.active_keys} / 2</td>
                    <td>{formatNumber(u.total_requests)}</td>
                    <td style={{ fontWeight: 600 }}>{formatNumber(u.total_tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// ADMIN: EMPLOYEES CRUD
// ============================================================
function AdminEmployees() {
  const [employees, setEmployees] = useState([]);
  const [showAdd, setShowAdd] = useState(false);
  const [resetTarget, setResetTarget] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    department: 'engineering',
    role: 'employee',
  });

  const load = async () => {
    const data = await apiFetch('/api/admin/employees');
    setEmployees(data.employees || []);
  };

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/admin/employees', { method: 'POST', body: JSON.stringify(form) });
      setShowAdd(false);
      setForm({ name: '', email: '', password: '', department: 'engineering', role: 'employee' });
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const toggleActive = async (emp) => {
    setError('');
    try {
      await apiFetch(`/api/admin/employees/${emp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !emp.active }),
      });
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch(`/api/admin/employees/${resetTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword }),
      });
      setResetTarget(null);
      setNewPassword('');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDelete = async (emp) => {
    if (!window.confirm(`Delete employee ${emp.email}? All their API keys and chats will be removed.`)) return;
    try {
      await apiFetch(`/api/admin/employees/${emp.id}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Employee Accounts</h2>
              <p className="card-desc">
                Create employee login ID &amp; password. Disabled accounts lose Portal and VS Code access instantly.
              </p>
            </div>
            <button className="btn btn-primary" onClick={() => setShowAdd(true)} type="button">
              <Plus size={14} /> Add Employee
            </button>
          </div>

          {error && <div className="alert alert-error">{error}</div>}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Keys</th>
                  <th>Tokens</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {employees.map((emp) => (
                  <tr key={emp.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{emp.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{emp.email}</div>
                    </td>
                    <td style={{ textTransform: 'capitalize' }}>{emp.department}</td>
                    <td>
                      <span className={`badge ${emp.role === 'admin' ? 'badge-accent' : ''}`}>{emp.role}</span>
                    </td>
                    <td>
                      <span className={`badge ${emp.active ? 'badge-success' : 'badge-danger'}`}>
                        <span className="dot" /> {emp.active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td>{emp.active_keys} / 2</td>
                    <td>{formatNumber(emp.total_tokens)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            setResetTarget(emp);
                            setNewPassword('');
                          }}
                          type="button"
                        >
                          <Lock size={12} /> Reset PW
                        </button>
                        <button className="btn btn-sm" onClick={() => toggleActive(emp)} type="button">
                          <Ban size={12} /> {emp.active ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => handleDelete(emp)}
                          type="button"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {showAdd && (
          <Modal title="Create Employee Account" onClose={() => setShowAdd(false)}>
            <form onSubmit={handleCreate}>
              <div className="field">
                <label>Full Name</label>
                <input
                  className="input"
                  required
                  placeholder="Rahul Sharma"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Work Email / Login ID</label>
                <input
                  className="input"
                  type="email"
                  required
                  placeholder="rahul@vervenovatech.com"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Initial Password (min 6 characters)</label>
                <input
                  className="input"
                  type="text"
                  required
                  minLength={6}
                  placeholder="Set strong password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Department</label>
                  <select
                    className="select"
                    value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })}
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Role</label>
                  <select
                    className="select"
                    value={form.role}
                    onChange={(e) => setForm({ ...form, role: e.target.value })}
                  >
                    <option value="employee">employee</option>
                    <option value="admin">admin</option>
                  </select>
                </div>
              </div>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setShowAdd(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Create Employee
                </button>
              </div>
            </form>
          </Modal>
        )}

        {resetTarget && (
          <Modal title={`Reset Password — ${resetTarget.name}`} onClose={() => setResetTarget(null)}>
            <form onSubmit={handleResetPassword}>
              <div className="field">
                <label>New Password</label>
                <input
                  className="input"
                  type="text"
                  required
                  minLength={6}
                  autoFocus
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setResetTarget(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Update Password
                </button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    </div>
  );
}

// ============================================================
// ADMIN: ALL API KEYS MONITOR
// ============================================================
function AdminKeys() {
  const [keys, setKeys] = useState([]);

  const load = async () => {
    const data = await apiFetch('/api/admin/keys');
    setKeys(data.keys || []);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const revoke = async (k) => {
    if (!window.confirm(`Revoke "${k.name}" belonging to ${k.user_name}?`)) return;
    await apiFetch(`/api/admin/keys/${k.id}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">All Employee API Keys</h2>
              <p className="card-desc">
                Full visibility across every key created by employees, with real-time request &amp; token usage.
              </p>
            </div>
            <button className="btn btn-sm" onClick={load} type="button">
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Key Name</th>
                  <th>Prefix</th>
                  <th>Status</th>
                  <th>Requests</th>
                  <th>Tokens Used</th>
                  <th>Last Used</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {keys.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 28 }}>
                      No employee API keys have been created yet.
                    </td>
                  </tr>
                ) : (
                  keys.map((k) => (
                    <tr key={k.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{k.user_name}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                          {k.user_email} · {k.user_department}
                        </div>
                      </td>
                      <td style={{ fontWeight: 500 }}>{k.name}</td>
                      <td className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {k.key_prefix}
                      </td>
                      <td>
                        <span className={`badge ${k.active ? 'badge-success' : 'badge-danger'}`}>
                          <span className="dot" /> {k.active ? 'Active' : 'Revoked'}
                        </span>
                      </td>
                      <td>{formatNumber(k.request_count)}</td>
                      <td style={{ fontWeight: 600 }}>{formatNumber(k.total_tokens)}</td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{formatDate(k.last_used_at)}</td>
                      <td style={{ textAlign: 'right' }}>
                        {k.active ? (
                          <button className="btn btn-sm btn-danger" onClick={() => revoke(k)} type="button">
                            Revoke
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// ADMIN: PROVIDERS & MODELS (DYNAMIC KEYS, RENAME, ADD)
// ============================================================
function AdminProviders({ onModelsChanged }) {
  const [providers, setProviders] = useState([]);
  const [ollamaDetected, setOllamaDetected] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [testResults, setTestResults] = useState({});
  const [error, setError] = useState('');

  const [addForm, setAddForm] = useState({
    provider_type: 'groq',
    display_name: '',
    model_slug: '',
    upstream_model: '',
    base_url: 'https://api.groq.com/openai/v1',
    api_key: '',
  });

  const [editForm, setEditForm] = useState({
    display_name: '',
    upstream_model: '',
    base_url: '',
    api_key: '',
    enabled: true,
  });

  const load = async () => {
    const data = await apiFetch('/api/admin/providers');
    setProviders(data.providers || []);
    setOllamaDetected(data.ollamaDetected || null);
    onModelsChanged?.();
  };

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, []);

  const handleTypeChange = (type) => {
    const defaults = {
      groq: { base_url: 'https://api.groq.com/openai/v1', upstream_model: 'llama-3.3-70b-versatile' },
      gemini: {
        base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
        upstream_model: 'gemini-2.5-flash',
      },
      ollama: { base_url: 'http://localhost:11434/v1', upstream_model: 'qwen2.5-coder:7b' },
      openai_compat: { base_url: 'http://localhost:4010/v1', upstream_model: '' },
    };
    setAddForm({ ...addForm, provider_type: type, ...(defaults[type] || {}) });
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/admin/providers', { method: 'POST', body: JSON.stringify(addForm) });
      setShowAdd(false);
      setAddForm({
        provider_type: 'groq',
        display_name: '',
        model_slug: '',
        upstream_model: 'llama-3.3-70b-versatile',
        base_url: 'https://api.groq.com/openai/v1',
        api_key: '',
      });
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const openEdit = (p) => {
    setEditTarget(p);
    setEditForm({
      display_name: p.display_name,
      upstream_model: p.upstream_model,
      base_url: p.base_url,
      api_key: '',
      enabled: p.enabled,
    });
  };

  const handleEdit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch(`/api/admin/providers/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      setEditTarget(null);
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleTest = async (id) => {
    setTestResults((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const res = await apiFetch(`/api/admin/providers/${id}/test`, { method: 'POST' });
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, message: err.message } }));
    }
  };

  const handleDelete = async (p) => {
    if (!window.confirm(`Delete provider "${p.display_name}"?`)) return;
    await apiFetch(`/api/admin/providers/${p.id}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="card-header">
          <div>
            <h2 className="card-title" style={{ fontSize: 16 }}>
              AI Providers &amp; Models
            </h2>
            <p className="card-desc">
              Manage Groq, Google Gemini, Docker/Local Ollama, or AWS Bedrock (via LiteLLM). Rename models or
              rotate API keys anytime.
            </p>
          </div>
          <div className="row-gap">
            <button className="btn btn-sm" onClick={load} type="button">
              <RefreshCw size={13} /> Refresh
            </button>
            <button className="btn btn-primary" onClick={() => setShowAdd(true)} type="button">
              <Plus size={14} /> Add Provider / Model
            </button>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {ollamaDetected?.available && !providers.some((p) => p.provider_type === 'ollama') && (
          <div className="alert alert-info">
            Local Ollama detected online ({ollamaDetected.models.join(', ') || 'no models pulled'}). You can
            add it using <strong>Add Provider / Model</strong>.
          </div>
        )}

        <div className="provider-grid">
          {providers.map((p) => {
            const tr = testResults[p.id];
            return (
              <div className="provider-card" key={p.id}>
                <div className="provider-card-top">
                  <div style={{ minWidth: 0 }}>
                    <div className="provider-card-name">{p.display_name}</div>
                    <div className="provider-card-sub">
                      {p.provider_label} · <code className="mono">{p.model_slug}</code>
                    </div>
                  </div>
                  <span className="status-inline">
                    <span
                      className={`status-dot ${
                        !p.enabled ? 'muted' : p.available ? 'active' : 'danger'
                      }`}
                    />
                    {!p.enabled ? 'Disabled' : p.available ? 'Active' : 'Offline'}
                  </span>
                </div>

                <div className="kv-box">
                  <div className="kv-row">
                    <span>Upstream Model</span>
                    <code className="mono">{p.upstream_model}</code>
                  </div>
                  <div className="kv-row">
                    <span>API Key</span>
                    <code className="mono">{p.masked_key}</code>
                  </div>
                  <div className="kv-row">
                    <span>Health</span>
                    <span>{p.status_note}</span>
                  </div>
                </div>

                {tr && (
                  <div
                    className={`alert ${tr.loading ? '' : tr.ok ? 'alert-success' : 'alert-error'}`}
                    style={{ margin: 0, padding: '7px 10px', fontSize: 12 }}
                  >
                    {tr.loading ? (
                      'Testing connection…'
                    ) : (
                      <span className="row-gap" style={{ gap: 6 }}>
                        {tr.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                        {tr.message}
                      </span>
                    )}
                  </div>
                )}

                <div className="divider" />

                <div className="row-gap" style={{ justifyContent: 'space-between' }}>
                  <div className="row-gap">
                    <button className="btn btn-sm" onClick={() => openEdit(p)} type="button">
                      <Pencil size={12} /> Rename / Change Key
                    </button>
                    <button className="btn btn-sm" onClick={() => handleTest(p.id)} type="button">
                      Test
                    </button>
                  </div>
                  <button className="btn btn-sm btn-danger" onClick={() => handleDelete(p)} type="button">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {showAdd && (
          <Modal title="Add Provider / Model" onClose={() => setShowAdd(false)}>
            <form onSubmit={handleAdd}>
              <div className="field">
                <label>Provider Type</label>
                <select
                  className="select"
                  value={addForm.provider_type}
                  onChange={(e) => handleTypeChange(e.target.value)}
                >
                  <option value="groq">Groq Cloud</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="ollama">Docker / Local (Ollama)</option>
                  <option value="openai_compat">OpenAI-Compatible / LiteLLM (AWS Bedrock)</option>
                </select>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label>Display Name (shown to employees)</label>
                  <input
                    className="input"
                    required
                    placeholder="Verve Nova Coder"
                    value={addForm.display_name}
                    onChange={(e) => setAddForm({ ...addForm, display_name: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Model ID (used in VS Code)</label>
                  <input
                    className="input mono"
                    required
                    placeholder="verve-nova-coder"
                    value={addForm.model_slug}
                    onChange={(e) => setAddForm({ ...addForm, model_slug: e.target.value })}
                  />
                </div>
              </div>
              <div className="field">
                <label>Upstream Model Name</label>
                <input
                  className="input mono"
                  required
                  placeholder="llama-3.3-70b-versatile / gemini-2.5-flash / qwen2.5-coder:7b"
                  value={addForm.upstream_model}
                  onChange={(e) => setAddForm({ ...addForm, upstream_model: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Base URL</label>
                <input
                  className="input mono"
                  required
                  value={addForm.base_url}
                  onChange={(e) => setAddForm({ ...addForm, base_url: e.target.value })}
                />
              </div>
              <div className="field">
                <label>
                  API Key {addForm.provider_type === 'ollama' ? '(optional for local Ollama)' : '(stored encrypted)'}
                </label>
                <input
                  className="input mono"
                  type="password"
                  required={addForm.provider_type === 'groq' || addForm.provider_type === 'gemini'}
                  placeholder="Paste API key"
                  value={addForm.api_key}
                  onChange={(e) => setAddForm({ ...addForm, api_key: e.target.value })}
                />
              </div>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setShowAdd(false)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Add Provider
                </button>
              </div>
            </form>
          </Modal>
        )}

        {editTarget && (
          <Modal title={`Edit — ${editTarget.display_name}`} onClose={() => setEditTarget(null)}>
            <form onSubmit={handleEdit}>
              <div className="field">
                <label>Display Name (rename anytime)</label>
                <input
                  className="input"
                  required
                  value={editForm.display_name}
                  onChange={(e) => setEditForm({ ...editForm, display_name: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Upstream Model Name</label>
                <input
                  className="input mono"
                  required
                  value={editForm.upstream_model}
                  onChange={(e) => setEditForm({ ...editForm, upstream_model: e.target.value })}
                />
              </div>
              <div className="field">
                <label>Base URL</label>
                <input
                  className="input mono"
                  required
                  value={editForm.base_url}
                  onChange={(e) => setEditForm({ ...editForm, base_url: e.target.value })}
                />
              </div>
              <div className="field">
                <label>New API Key (leave blank to keep current key: {editTarget.masked_key})</label>
                <input
                  className="input mono"
                  type="password"
                  placeholder="Paste new key to rotate"
                  value={editForm.api_key}
                  onChange={(e) => setEditForm({ ...editForm, api_key: e.target.value })}
                />
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={editForm.enabled}
                  onChange={(e) => setEditForm({ ...editForm, enabled: e.target.checked })}
                />
                Enabled for employees
              </label>
              <div className="modal-actions">
                <button className="btn" type="button" onClick={() => setEditTarget(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" type="submit">
                  Save Changes
                </button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    </div>
  );
}

// ============================================================
// ADMIN: AUDIT LOGS
// ============================================================
function AdminAudit() {
  const [logs, setLogs] = useState([]);

  const load = async () => {
    const data = await apiFetch('/api/admin/audit');
    setLogs(data.logs || []);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  return (
    <div className="content">
      <div className="content-narrow">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Security Audit Logs</h2>
              <p className="card-desc">Track logins, key creation/revocation, provider updates, and policy edits.</p>
            </div>
            <button className="btn btn-sm" onClick={load} type="button">
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {formatDate(l.created_at)}
                    </td>
                    <td style={{ fontWeight: 500, fontSize: 12.5 }}>{l.actor_email}</td>
                    <td>
                      <code className="badge mono">{l.action}</code>
                    </td>
                    <td style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{l.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// MAIN APP SHELL
// ============================================================
const TITLES = {
  chat: 'Chat Workspace',
  keys: 'My API Keys',
  vscode: 'VS Code Setup',
  docs: 'Verve Nova Knowledge Base',
  admin_overview: 'Admin Overview',
  admin_employees: 'Employees',
  admin_keys: 'All Employee API Keys',
  admin_providers: 'Providers & Models',
  admin_audit: 'Audit Logs',
};

export default function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [tab, setTab] = useState('chat');
  const [models, setModels] = useState([]);
  const [modelsLoading, setModelsLoading] = useState(true);

  const loadModels = async () => {
    setModelsLoading(true);
    try {
      const data = await apiFetch('/api/models');
      setModels(data.models || []);
    } catch {
      setModels([]);
    } finally {
      setModelsLoading(false);
    }
  };

  useEffect(() => {
    const startTime = Date.now();
    const token = getToken();
    const isChatRoute = window.location.pathname === '/chat';

    const finishBoot = () => {
      const elapsed = Date.now() - startTime;
      const wait = Math.max(0, 900 - elapsed);
      setTimeout(() => {
        setBooting(false);
        const splash = document.getElementById('vnt-boot-splash');
        if (splash) {
          splash.classList.add('is-hidden');
          setTimeout(() => splash.remove(), 500);
        }
      }, wait);
    };

    if (!token) {
      finishBoot();
      return;
    }
    apiFetch('/api/auth/me')
      .then((data) => {
        setUser(data.user);
        setTab(isChatRoute ? 'chat' : data.user.role === 'admin' ? 'admin_overview' : 'keys');
      })
      .catch(() => setToken(''))
      .finally(finishBoot);
  }, []);

  useEffect(() => {
    if (user) loadModels();
  }, [user]);

  const handleLogout = () => {
    setToken('');
    setUser(null);
    setModels([]);
  };

  if (booting) {
    return null;
  }

  if (!user) {
    return (
      <LoginScreen
        onLogin={(u) => {
          setUser(u);
          const isChatRoute = window.location.pathname === '/chat';
          setTab(isChatRoute ? 'chat' : u.role === 'admin' ? 'admin_overview' : 'keys');
        }}
      />
    );
  }

  const isAdmin = user.role === 'admin';

  // Dedicated full-screen Claude-style Chat Workspace on /chat (opens in new tab)
  if (tab === 'chat' || window.location.pathname === '/chat') {
    return (
      <ChatWorkspace
        user={user}
        models={models}
        modelsLoading={modelsLoading}
        onBackToPortal={() => {
          window.location.href = '/';
        }}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-row" style={{ gap: 10 }}>
            <img src="/vnt-logo.png" alt="Verve Nova Technologies" className="vnt-sidebar-free-logo" />
            <div style={{ minWidth: 0 }}>
              <div className="brand-title">Verve Nova</div>
              <div className="brand-sub">Technologies · Private AI</div>
            </div>
          </div>
        </div>

        <div className="nav-section">Workspace</div>
        <a
          className="nav-item"
          href="/chat"
          target="_blank"
          rel="noopener noreferrer"
          style={{ textDecoration: 'none', justifyContent: 'space-between' }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
            <MessageSquare size={15} /> Open AI Chat
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>↗</span>
        </a>
        <button className={`nav-item ${tab === 'keys' ? 'active' : ''}`} onClick={() => setTab('keys')}>
          <KeyRound size={15} /> My API Keys
        </button>
        <button className={`nav-item ${tab === 'vscode' ? 'active' : ''}`} onClick={() => setTab('vscode')}>
          <Code2 size={15} /> VS Code Setup
        </button>
        <button className={`nav-item ${tab === 'docs' ? 'active' : ''}`} onClick={() => setTab('docs')}>
          <BookOpen size={15} /> Company Knowledge
        </button>

        {isAdmin && (
          <>
            <div className="nav-section">Administration</div>
            <button
              className={`nav-item ${tab === 'admin_overview' ? 'active' : ''}`}
              onClick={() => setTab('admin_overview')}
            >
              <LayoutDashboard size={15} /> Overview
            </button>
            <button
              className={`nav-item ${tab === 'admin_employees' ? 'active' : ''}`}
              onClick={() => setTab('admin_employees')}
            >
              <Users size={15} /> Employees
            </button>
            <button
              className={`nav-item ${tab === 'admin_keys' ? 'active' : ''}`}
              onClick={() => setTab('admin_keys')}
            >
              <KeyRound size={15} /> All API Keys
            </button>
            <button
              className={`nav-item ${tab === 'admin_providers' ? 'active' : ''}`}
              onClick={() => setTab('admin_providers')}
            >
              <Cpu size={15} /> Providers &amp; Models
            </button>
            <button
              className={`nav-item ${tab === 'admin_audit' ? 'active' : ''}`}
              onClick={() => setTab('admin_audit')}
            >
              <ShieldCheck size={15} /> Audit Logs
            </button>
          </>
        )}

        <div className="sidebar-footer">
          <div className="user-chip">
            <div style={{ minWidth: 0 }}>
              <div className="user-name">{user.name}</div>
              <div className="user-meta">
                {user.role} · {user.department}
              </div>
            </div>
            <button className="btn-icon" onClick={handleLogout} title="Sign out" type="button">
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <h1>{TITLES[tab]}</h1>
          <div className="row-gap" style={{ gap: 12 }}>
            <span className="status-inline" style={{ fontSize: 12 }}>
              <span className="status-dot active" />
              {models.length} model{models.length === 1 ? '' : 's'} active
            </span>
            <span className="topbar-divider" />
            <span className="muted-meta">Verve Nova Technologies</span>
          </div>
        </header>

        {tab === 'chat' && <ChatView models={models} />}
        {tab === 'keys' && <MyKeysView />}
        {tab === 'vscode' && <VsCodeView models={models} />}
        {tab === 'docs' && <KnowledgeBaseView isAdmin={isAdmin} />}
        {tab === 'admin_overview' && isAdmin && <AdminOverview />}
        {tab === 'admin_employees' && isAdmin && <AdminEmployees />}
        {tab === 'admin_keys' && isAdmin && <AdminKeys />}
        {tab === 'admin_providers' && isAdmin && <AdminProviders onModelsChanged={loadModels} />}
        {tab === 'admin_audit' && isAdmin && <AdminAudit />}
      </main>
    </div>
  );
}
