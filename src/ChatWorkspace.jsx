import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Trash2,
  Copy,
  Check,
  Globe,
  Sparkles,
  Brain,
  ListChecks,
  Paperclip,
  X,
  LogOut,
  ExternalLink,
  MessageSquare,
  ArrowUp,
  LayoutGrid,
  BookOpen,
  ChevronDown,
  PanelLeft,
  Cpu,
} from 'lucide-react';
import { apiFetch, getToken } from './api';

const MODES = [
  { id: 'normal', label: 'Chat', icon: MessageSquare, hint: 'General conversation & daily work' },
  { id: 'deep_search', label: 'Deep Search', icon: Sparkles, hint: 'Multi-source web research with citations' },
  { id: 'thinking', label: 'Thinking', icon: Brain, hint: 'Step-by-step reasoning before answering' },
  { id: 'plan', label: 'Plan', icon: ListChecks, hint: 'Structured action plan & checklist' },
];

function formatSimpleModelName(m) {
  const raw = String(m?.display_name || m?.model_slug || '').trim();
  return raw
    .replace(/^Groq\s+Flagship\s*\(([^)]+)\)$/i, '$1')
    .replace(/^Groq\s+/i, '')
    .replace(/^Google\s+/i, '')
    .replace(/^Local\s+Docker\s*\(([^)]+)\)$/i, '$1 (Local)')
    .trim();
}

function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };
  return (
    <button className="vnt-ghost-btn" onClick={handleCopy} type="button">
      {copied ? <Check size={12} /> : <Copy size={12} />}
      {copied ? 'Copied' : label}
    </button>
  );
}

function renderInline(text) {
  const tokens = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith('**') && tok.endsWith('**')) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`')) {
      return <code key={i}>{tok.slice(1, -1)}</code>;
    }
    return <React.Fragment key={i}>{tok}</React.Fragment>;
  });
}

function renderMarkdownBlock(block, keyPrefix) {
  const lines = String(block || '').split('\n');
  const elements = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Markdown table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:\-|]+\|$/.test(lines[i + 1].trim())) {
      const parseRow = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      elements.push(
        <div key={`${keyPrefix}-t-${i}`} className="vnt-md-table-wrap">
          <table className="vnt-md-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td key={ci}>{renderInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      elements.push(<hr key={`${keyPrefix}-hr-${i}`} className="vnt-md-hr" />);
      i += 1;
      continue;
    }

    // Heading (#, ##, ###)
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      elements.push(
        <div key={`${keyPrefix}-h-${i}`} className="vnt-md-heading">
          {renderInline(hMatch[2])}
        </div>
      );
      i += 1;
      continue;
    }

    if (trimmed === '') {
      elements.push(<div key={`${keyPrefix}-sp-${i}`} style={{ height: 6 }} />);
    } else {
      elements.push(
        <div key={`${keyPrefix}-p-${i}`} className="vnt-md-line">
          {renderInline(line)}
        </div>
      );
    }
    i += 1;
  }

  return elements;
}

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
        return <React.Fragment key={idx}>{renderMarkdownBlock(part, idx)}</React.Fragment>;
      })}
    </div>
  );
}

const QUICK_ACTIONS = [
  { label: 'Write code', mode: 'normal', icon: MessageSquare, prompt: 'Help me design and write clean production code for: ' },
  { label: 'Research live web', mode: 'deep_search', icon: Sparkles, prompt: 'Do deep research with latest sources on: ' },
  { label: 'Think through a problem', mode: 'thinking', icon: Brain, prompt: 'Walk me through step by step: ' },
  { label: 'Create a plan', mode: 'plan', icon: ListChecks, prompt: 'Create a structured execution plan for: ' },
];

export default function ChatWorkspace({ user, models, modelsLoading = false, onBackToPortal, onLogout }) {
  const [conversations, setConversations] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [mode, setMode] = useState('normal');
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [useCompanyContext, setUseCompanyContext] = useState(true);
  const [autoWebSearch, setAutoWebSearch] = useState(true);
  const [attachments, setAttachments] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef(null);
  const fileInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const modeMenuRef = useRef(null);
  const modelMenuRef = useRef(null);

  const firstName = String(user?.name || 'there').trim().split(/\s+/)[0];
  const initial = firstName.charAt(0).toUpperCase() || 'V';
  const currentMode = MODES.find((m) => m.id === mode) || MODES[0];
  const CurrentModeIcon = currentMode.icon;
  const currentModel = models.find((m) => m.model_slug === selectedModel) || models[0] || null;

  useEffect(() => {
    if (models.length && !selectedModel) {
      // Prefer flagship cloud model (Groq 120B / Gemini / Qwen) over tiny local 1.5B by default
      const preferred =
        models.find((m) => m.model_slug === 'verve-nova-fast') ||
        models.find((m) => m.model_slug === 'verve-nova-gemini') ||
        models.find((m) => !String(m.model_slug).includes('local')) ||
        models[0];
      setSelectedModel(preferred.model_slug);
    }
  }, [models, selectedModel]);

  useEffect(() => {
    const onDocClick = (e) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target)) {
        setModeMenuOpen(false);
      }
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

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

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const filteredConversations = conversations.filter((c) =>
    String(c.title || '').toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const openConversation = async (id) => {
    setError('');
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
    setAttachments([]);
    setError('');
  };

  const deleteConversation = async (e, id) => {
    e.stopPropagation();
    await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (activeId === id) startNewChat();
    loadConversations();
  };

  const handleFilePick = async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 4);
    e.target.value = '';
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        if (file.size > 4 * 1024 * 1024) {
          setError(`Image "${file.name}" is larger than 4 MB.`);
          continue;
        }
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(file);
        });
        setAttachments((prev) => [
          ...prev,
          { id: `${Date.now()}-${file.name}`, kind: 'image', name: file.name, dataUrl },
        ]);
      } else {
        if (file.size > 512 * 1024) {
          setError(`File "${file.name}" is larger than 512 KB.`);
          continue;
        }
        const content = await file.text();
        setAttachments((prev) => [
          ...prev,
          { id: `${Date.now()}-${file.name}`, kind: 'file', name: file.name, content },
        ]);
      }
    }
  };

  const removeAttachment = (id) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const sendMessage = async (e) => {
    e?.preventDefault();
    const text = input.trim();
    if ((!text && attachments.length === 0) || sending || !selectedModel) return;

    const currentAttachments = [...attachments];
    const displayLabel =
      currentAttachments.length > 0
        ? `${currentAttachments.map((a) => `[${a.name}]`).join(' ')}\n${text || 'Analyze attached files.'}`
        : text;

    setInput('');
    setAttachments([]);
    setError('');
    setSending(true);
    const assistantTmpId = `srv-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: `tmp-${Date.now()}`, role: 'user', content: displayLabel },
      {
        id: assistantTmpId,
        role: 'assistant',
        content: '',
        reasoning: '',
        sources: [],
        webSources: [],
        webSearchTriggered: false,
        redacted_secret: false,
        model_slug: selectedModel,
        mode,
        streaming: true,
      },
    ]);

    try {
      const token = getToken();
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          conversation_id: activeId,
          model_slug: selectedModel,
          message: text,
          mode,
          stream: true,
          useCompanyContext,
          autoWebSearch,
          attachments: currentAttachments.map(({ kind, name, content, dataUrl }) => ({
            kind,
            name,
            content,
            dataUrl,
          })),
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Request failed (${res.status})`);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') || !res.body) {
        const data = await res.json();
        setActiveId(data.conversation_id);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantTmpId
              ? {
                  ...m,
                  content: data.reply,
                  reasoning: data.reasoning || '',
                  sources: data.sources || [],
                  webSources: data.webSources || [],
                  webSearchTriggered: Boolean(data.webSearchTriggered),
                  redacted_secret: Boolean(data.redacted_secret),
                  mode: data.mode,
                  streaming: false,
                }
              : m
          )
        );
        loadConversations();
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const ev = JSON.parse(jsonStr);
            if (ev.type === 'meta') {
              if (ev.conversation_id) setActiveId(ev.conversation_id);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantTmpId
                    ? {
                        ...m,
                        sources: ev.sources || [],
                        webSources: ev.webSources || [],
                        webSearchTriggered: Boolean(ev.webSearchTriggered),
                        redacted_secret: Boolean(ev.redacted_secret),
                        mode: ev.mode || m.mode,
                      }
                    : m
                )
              );
            } else if (ev.type === 'delta') {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantTmpId ? { ...m, content: (m.content || '') + ev.content } : m))
              );
            } else if (ev.type === 'reasoning') {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantTmpId ? { ...m, reasoning: (m.reasoning || '') + ev.content } : m))
              );
            } else if (ev.type === 'done') {
              if (ev.conversation_id) setActiveId(ev.conversation_id);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantTmpId
                    ? {
                        ...m,
                        content: ev.reply ?? m.content,
                        reasoning: ev.reasoning ?? m.reasoning,
                        sources: ev.sources || m.sources,
                        webSources: ev.webSources || m.webSources,
                        webSearchTriggered: Boolean(ev.webSearchTriggered),
                        redacted_secret: Boolean(ev.redacted_secret),
                        mode: ev.mode || m.mode,
                        streaming: false,
                      }
                    : m
                )
              );
            }
          } catch {
            // ignore partial JSON
          }
        }
      }
      loadConversations();
    } catch (err) {
      setError(err.message);
      setMessages((prev) => prev.slice(0, -2));
      setInput(text);
      setAttachments(currentAttachments);
    } finally {
      setSending(false);
    }
  };

  const composerUI = (
    <div className="vnt-composer-wrap">
      <div className="vnt-composer">
        {attachments.length > 0 && (
          <div className="attachment-row">
            {attachments.map((a) => (
              <div key={a.id} className="attachment-chip">
                {a.kind === 'image' ? (
                  <img src={a.dataUrl} alt={a.name} className="attachment-thumb" />
                ) : (
                  <Paperclip size={12} />
                )}
                <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {a.name}
                </span>
                <button
                  className="btn-icon"
                  style={{ padding: 1 }}
                  type="button"
                  onClick={() => removeAttachment(a.id)}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          placeholder={
            mode === 'deep_search'
              ? 'Enter a topic for deep multi-source research…'
              : mode === 'thinking'
              ? 'Ask a complex question for step-by-step thinking…'
              : mode === 'plan'
              ? 'Describe your goal to draft an action plan…'
              : 'How can I help you today?'
          }
          value={input}
          rows={messages.length === 0 ? 2 : 1}
          disabled={models.length === 0}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendMessage();
            }
          }}
        />

        <div className="vnt-composer-bottom">
          <div className="row-gap" style={{ gap: 6 }}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.txt,.md,.csv,.json,.js,.jsx,.ts,.tsx,.py,.html,.css,.sql,.yaml,.yml,.log"
              style={{ display: 'none' }}
              onChange={handleFilePick}
            />
            <button
              type="button"
              className="vnt-plus-btn"
              title="Attach file or image"
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={16} />
            </button>

            <div className="vnt-mode-dropdown" ref={modeMenuRef}>
              <button
                type="button"
                className={`vnt-mode-trigger ${mode !== 'normal' ? 'is-active' : ''}`}
                onClick={() => setModeMenuOpen((v) => !v)}
              >
                <CurrentModeIcon size={13} />
                <span>{currentMode.label}</span>
                <ChevronDown size={12} />
              </button>

              {modeMenuOpen && (
                <div className="vnt-mode-menu">
                  {MODES.map((m) => {
                    const Icon = m.icon;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={`vnt-mode-option ${mode === m.id ? 'selected' : ''}`}
                        onClick={() => {
                          setMode(m.id);
                          setModeMenuOpen(false);
                        }}
                      >
                        <Icon size={14} />
                        <div>
                          <div className="vnt-mode-opt-title">{m.label}</div>
                          <div className="vnt-mode-opt-sub">{m.hint}</div>
                        </div>
                        {mode === m.id && <Check size={13} style={{ marginLeft: 'auto' }} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              className="vnt-mode-trigger"
              onClick={() => setAutoWebSearch((v) => !v)}
              style={{ opacity: autoWebSearch ? 1 : 0.55 }}
              title={
                autoWebSearch
                  ? 'Auto Web Search is ON — searches live web when not in company docs'
                  : 'Auto Web Search is OFF — click to enable live web fallback'
              }
            >
              <Globe size={13} />
              <span>{autoWebSearch ? 'Web ON' : 'Web OFF'}</span>
            </button>
          </div>

          <button
            type="button"
            className="vnt-send-btn"
            onClick={sendMessage}
            disabled={sending || (!input.trim() && attachments.length === 0) || models.length === 0}
            title="Send message"
          >
            <ArrowUp size={16} />
          </button>
        </div>
      </div>

      <div className="vnt-below-composer">
        <button
          type="button"
          className={`vnt-switch-btn ${useCompanyContext ? 'is-on' : ''}`}
          onClick={() => setUseCompanyContext((v) => !v)}
        >
          <span className="vnt-switch-track">
            <span className="vnt-switch-thumb" />
          </span>
          <span>Company Knowledge</span>
        </button>

        <div className="vnt-model-dropdown" ref={modelMenuRef}>
          <button
            type="button"
            className={`vnt-model-trigger ${modelMenuOpen ? 'is-open' : ''}`}
            disabled={models.length === 0}
            onClick={() => setModelMenuOpen((v) => !v)}
          >
            <Cpu size={13} className="vnt-model-trigger-icon" />
            <span className="vnt-model-trigger-name">
              {currentModel ? formatSimpleModelName(currentModel) : 'Select model'}
            </span>
            <ChevronDown size={13} className={`vnt-model-chev ${modelMenuOpen ? 'is-open' : ''}`} />
          </button>

          {modelMenuOpen && (
            <div className="vnt-model-menu open-up">
              <div className="vnt-model-menu-head">Select Model</div>
              {models.map((m) => {
                const isSelected = m.model_slug === selectedModel;
                const isLocal = m.provider_type === 'ollama' || m.provider_type === 'openai_compat';
                return (
                  <button
                    key={m.model_slug}
                    type="button"
                    className={`vnt-model-option ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      setSelectedModel(m.model_slug);
                      setModelMenuOpen(false);
                    }}
                  >
                    <div className={`vnt-model-opt-icon ${isLocal ? 'is-local' : ''}`}>
                      <Cpu size={13} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="vnt-model-opt-title">{formatSimpleModelName(m)}</div>
                    </div>
                    {isSelected && <Check size={14} className="vnt-model-check" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="vnt-shell">
      {sidebarOpen && (
        <aside className="vnt-sidebar">
          <div className="vnt-side-header">
            <div className="vnt-side-brand">
              <img src="/vnt-logo.png" alt="Verve Nova" />
              <span>Verve Nova</span>
            </div>
            <button
              className="btn-icon"
              type="button"
              title="Collapse sidebar"
              onClick={() => setSidebarOpen(false)}
            >
              <PanelLeft size={16} />
            </button>
          </div>

          <nav className="vnt-side-nav">
            <button className="vnt-side-btn primary-row" onClick={startNewChat} type="button">
              <Plus size={15} /> New
            </button>
            <button
              className={`vnt-side-btn ${searchOpen ? 'is-open' : ''}`}
              onClick={() => setSearchOpen((v) => !v)}
              type="button"
            >
              <Search size={15} /> Search
            </button>
            {searchOpen && (
              <div className="vnt-search-inline">
                <input
                  ref={searchInputRef}
                  placeholder="Filter chats…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button className="btn-icon" style={{ padding: 2 }} onClick={() => setSearchQuery('')} type="button">
                    <X size={12} />
                  </button>
                )}
              </div>
            )}
            <button className="vnt-side-btn" onClick={onBackToPortal} type="button">
              <LayoutGrid size={15} /> Admin Portal
            </button>
            <button className="vnt-side-btn" onClick={onBackToPortal} type="button">
              <BookOpen size={15} /> Knowledge
            </button>
          </nav>

          <div className="vnt-recents-title">Recents</div>
          <div className="vnt-recents-list">
            {filteredConversations.length === 0 ? (
              <div className="vnt-empty-recents">
                {searchQuery ? 'No matching chats.' : 'Your recent chats appear here.'}
              </div>
            ) : (
              filteredConversations.map((c) => (
                <div
                  key={c.id}
                  className={`vnt-recent-item ${activeId === c.id ? 'active' : ''}`}
                  onClick={() => openConversation(c.id)}
                  role="button"
                  tabIndex={0}
                >
                  <span>{c.title}</span>
                  <button
                    className="vnt-recent-del"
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

          <div className="vnt-side-footer">
            <div className="vnt-profile-row">
              <div className="vnt-avatar">{initial}</div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="vnt-profile-name">{user.name}</div>
                <div className="vnt-profile-sub">
                  {user.role} · Verve Nova
                </div>
              </div>
              <button className="btn-icon" onClick={onLogout} title="Sign out" type="button">
                <LogOut size={15} />
              </button>
            </div>
          </div>
        </aside>
      )}

      <main className="vnt-main">
        <div className={`vnt-topbar ${messages.length > 0 ? 'bordered' : ''}`}>
          <div className="row-gap">
            {!sidebarOpen && (
              <button
                className="btn-icon"
                type="button"
                title="Open sidebar"
                onClick={() => setSidebarOpen(true)}
              >
                <PanelLeft size={17} />
              </button>
            )}
            {messages.length > 0 && (
              <span className="vnt-session-title">
                {conversations.find((c) => c.id === activeId)?.title || 'Chat Session'}
              </span>
            )}
          </div>

          <div className="row-gap">
            <div className="vnt-plan-pill">
              <span className={`vnt-status-dot ${modelsLoading ? 'loading' : ''}`} />
              <span>{modelsLoading ? 'Connecting…' : `Private AI · ${models.length} active`}</span>
            </div>
          </div>
        </div>

        {modelsLoading ? (
          <div className="vnt-home">
            <div className="vnt-loader vnt-loader-full">
              <img src="/vnt-logo.png" alt="Verve Nova" className="vnt-fade-logo" />
              <span className="vnt-loader-label">Connecting to Verve Nova…</span>
            </div>
          </div>
        ) : models.length === 0 ? (
          <div className="vnt-home">
            <div className="alert alert-error" style={{ maxWidth: 460 }}>
              No AI providers are currently live. Open <strong>Admin Portal → Providers &amp; Models</strong>{' '}
              to enable a provider.
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="vnt-home">
            <div className="vnt-greeting">
              <img src="/vnt-logo.png" alt="Verve Nova Technologies" className="vnt-greeting-logo" />
              <h1>
                What&apos;s on your mind, <span className="vnt-name-grad">{firstName}</span>?
              </h1>
            </div>
            <p className="vnt-hero-sub">
              Your private enterprise assistant for code, live research, planning, and internal docs.
            </p>
            {error && (
              <div className="alert alert-error" style={{ maxWidth: 680, width: '100%' }}>
                {error}
              </div>
            )}
            {composerUI}
            <div className="vnt-quick-row">
              {QUICK_ACTIONS.map((qa) => {
                const Icon = qa.icon;
                return (
                  <button
                    key={qa.label}
                    type="button"
                    className="vnt-quick-chip"
                    onClick={() => {
                      setMode(qa.mode);
                      setInput(qa.prompt);
                    }}
                  >
                    <Icon size={13} />
                    <span>{qa.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            <div className="vnt-messages-scroll">
              <div className="vnt-messages-inner">
                {messages.map((m) => (
                  <div key={m.id} className={`vnt-msg ${m.role}`}>
                    {m.role === 'user' ? (
                      <div className="vnt-user-bubble">
                        <MessageBody content={m.content} />
                      </div>
                    ) : (
                      <div className="vnt-ai-block">
                        <div className="vnt-ai-head">
                          <img src="/vnt-logo.png" alt="" className="vnt-ai-icon" />
                          <span>
                            Verve Nova AI
                            {m.mode && m.mode !== 'normal' ? ` · ${m.mode.replace('_', ' ')}` : ''}
                          </span>
                          <div style={{ marginLeft: 'auto' }}>
                            <CopyButton text={m.content} />
                          </div>
                        </div>

                        {m.reasoning && (
                          <details className="reasoning-box">
                            <summary>Thinking process</summary>
                            <pre>{m.reasoning}</pre>
                          </details>
                        )}

                        <div className="vnt-ai-body">
                          <MessageBody content={m.content} />
                        </div>

                        {m.redacted_secret && (
                          <div className="alert alert-info" style={{ marginTop: 8, marginBottom: 0, padding: '6px 10px', fontSize: 12 }}>
                            Potential secret/API key detected and auto-redacted before sending.
                          </div>
                        )}

                        {m.sources?.length > 0 && (
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 8 }}>
                            Company context:{' '}
                            {m.sources.map((s) => (
                              <span key={s.id} className="badge" style={{ marginRight: 6 }}>
                                {s.title}
                              </span>
                            ))}
                          </div>
                        )}

                        {m.webSources?.length > 0 && (
                          <div className="web-sources">
                            {m.webSources.map((w, i) => (
                              <a
                                key={w.url}
                                href={w.url}
                                target="_blank"
                                rel="noreferrer"
                                className="web-source-chip"
                                title={w.title}
                              >
                                <ExternalLink size={10} />
                                [{i + 1}] {w.title}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {sending && (
                  <div className="vnt-msg assistant">
                    <div className="vnt-ai-block">
                      <div className="vnt-ai-head">
                        <img src="/vnt-logo.png" alt="" className="vnt-ai-icon" />
                        <span>Verve Nova AI</span>
                      </div>
                      <div className="vnt-thinking-row">
                        <div className="vnt-typing-dots">
                          <span />
                          <span />
                          <span />
                        </div>
                        <span className="vnt-thinking-pulse">
                          {mode === 'deep_search'
                            ? 'Researching across live sources…'
                            : mode === 'thinking'
                            ? 'Thinking step by step…'
                            : mode === 'plan'
                            ? 'Drafting structured plan…'
                            : 'Thinking…'}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {error && <div className="alert alert-error">{error}</div>}
                <div ref={endRef} />
              </div>
            </div>

            <div className="vnt-bottom-dock">{composerUI}</div>
          </>
        )}
      </main>
    </div>
  );
}
