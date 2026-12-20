import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Send,
  Trash2,
  Copy,
  Check,
  ArrowLeft,
  Globe,
  Sparkles,
  Brain,
  ListChecks,
  Paperclip,
  X,
  LogOut,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import { apiFetch } from './api';

const MODES = [
  { id: 'normal', label: 'Chat', icon: MessageSquare, hint: 'Normal chat (auto web search fallback)' },
  { id: 'web_search', label: 'Web Search', icon: Globe, hint: 'Search live web for current answers' },
  { id: 'deep_search', label: 'Deep Search', icon: Sparkles, hint: 'Multi-query research with citations' },
  { id: 'thinking', label: 'Thinking', icon: Brain, hint: 'Step-by-step reasoning before answering' },
  { id: 'plan', label: 'Plan', icon: ListChecks, hint: 'Structured action plan & checklist' },
];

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
    <button className="btn btn-sm" onClick={handleCopy} type="button">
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
        return <span key={idx}>{renderInline(part)}</span>;
      })}
    </div>
  );
}

export default function ChatWorkspace({ user, models, onBackToPortal, onLogout }) {
  const [conversations, setConversations] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [mode, setMode] = useState('normal');
  const [useCompanyContext, setUseCompanyContext] = useState(true);
  const [autoWebSearch, setAutoWebSearch] = useState(true);
  const [attachments, setAttachments] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef(null);
  const fileInputRef = useRef(null);

  const firstName = String(user?.name || 'there').trim().split(/\s+/)[0];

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
        setAttachments((prev) => [...prev, { id: `${Date.now()}-${file.name}`, kind: 'image', name: file.name, dataUrl }]);
      } else {
        if (file.size > 512 * 1024) {
          setError(`File "${file.name}" is larger than 512 KB.`);
          continue;
        }
        const content = await file.text();
        setAttachments((prev) => [...prev, { id: `${Date.now()}-${file.name}`, kind: 'file', name: file.name, content }]);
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
    setMessages((prev) => [
      ...prev,
      { id: `tmp-${Date.now()}`, role: 'user', content: displayLabel },
    ]);

    try {
      const data = await apiFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          conversation_id: activeId,
          model_slug: selectedModel,
          message: text,
          mode,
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
      setActiveId(data.conversation_id);
      setMessages((prev) => [
        ...prev,
        {
          id: `srv-${Date.now()}`,
          role: 'assistant',
          content: data.reply,
          reasoning: data.reasoning || '',
          sources: data.sources || [],
          webSources: data.webSources || [],
          webSearchTriggered: Boolean(data.webSearchTriggered),
          redacted_secret: Boolean(data.redacted_secret),
          model_slug: selectedModel,
          mode: data.mode,
        },
      ]);
      loadConversations();
    } catch (err) {
      setError(err.message);
      setMessages((prev) => prev.slice(0, -1));
      setInput(text);
      setAttachments(currentAttachments);
    } finally {
      setSending(false);
    }
  };

  const composerUI = (
    <>
      <div className="claude-composer-card">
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
            mode === 'web_search'
              ? 'Search the live web and ask anything…'
              : mode === 'deep_search'
              ? 'Enter a topic for deep multi-source research…'
              : mode === 'thinking'
              ? 'Ask a complex problem for step-by-step thinking…'
              : mode === 'plan'
              ? 'Describe a goal to generate a structured action plan…'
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

        <div className="claude-composer-bar">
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
              className="attach-btn"
              title="Upload file or image"
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={15} />
            </button>

            <div className="mode-pills">
              {MODES.map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    title={m.hint}
                    className={`mode-pill ${mode === m.id ? 'active' : ''}`}
                    onClick={() => setMode(m.id)}
                  >
                    <Icon size={12} />
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="row-gap" style={{ gap: 6 }}>
            <select
              className="model-select-pill"
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              disabled={models.length === 0}
            >
              {models.map((m) => (
                <option key={m.model_slug} value={m.model_slug}>
                  {m.display_name}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ borderRadius: 999, padding: '6px 12px' }}
              onClick={sendMessage}
              disabled={sending || (!input.trim() && attachments.length === 0) || models.length === 0}
            >
              <Send size={13} />
            </button>
          </div>
        </div>
      </div>

      <div className="claude-subfooter">
        <div className="row-gap" style={{ gap: 14 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoWebSearch}
              onChange={(e) => setAutoWebSearch(e.target.checked)}
            />
            Auto Web Search
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={useCompanyContext}
              onChange={(e) => setUseCompanyContext(e.target.checked)}
            />
            Verve Nova Knowledge
          </label>
        </div>
        <span>Secrets auto-redacted · Enter to send</span>
      </div>
    </>
  );

  return (
    <div className="claude-shell">
      <aside className="claude-sidebar">
        <div className="claude-side-top">
          <div className="brand-row" style={{ gap: 8 }}>
            <div className="brand-mark sm">
              <img src="/vnt-logo.png" alt="Verve Nova Technologies" />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="brand-title" style={{ fontSize: 13.5 }}>
                Verve Nova
              </div>
              <div className="brand-sub" style={{ fontSize: 10.5 }}>
                Private AI Chat
              </div>
            </div>
          </div>
          <button
            className="btn btn-sm"
            style={{ padding: '4px 8px', fontSize: 11.5 }}
            onClick={onBackToPortal}
            type="button"
            title="Back to Portal / Admin"
          >
            <ArrowLeft size={12} /> Portal
          </button>
        </div>

        <button className="btn btn-dark" style={{ width: '100%' }} onClick={startNewChat} type="button">
          <Plus size={14} /> New chat
        </button>

        <div className="claude-search-wrap">
          <Search size={13} />
          <input
            className="claude-search-input"
            placeholder="Search chats…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="claude-recents-label">Recents</div>
        <div className="chat-list" style={{ marginTop: 0 }}>
          {filteredConversations.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '8px 10px' }}>
              {searchQuery ? 'No matching chats.' : 'No conversations yet.'}
            </div>
          ) : (
            filteredConversations.map((c) => (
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

        <div className="sidebar-footer">
          <div className="user-chip">
            <div style={{ minWidth: 0 }}>
              <div className="user-name">{user.name}</div>
              <div className="user-meta">
                {user.role} · {user.department}
              </div>
            </div>
            <button className="btn-icon" onClick={onLogout} title="Sign out" type="button">
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>

      <main className="claude-main">
        <div className={`claude-topbar ${messages.length > 0 ? 'bordered' : ''}`}>
          <div className="row-gap">
            {messages.length > 0 && (
              <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>
                {conversations.find((c) => c.id === activeId)?.title || 'Chat Session'}
              </span>
            )}
          </div>
          <div className="row-gap">
            <span className="badge badge-success">
              <span className="dot" /> {models.length} live model{models.length === 1 ? '' : 's'}
            </span>
            <span className="badge">Verve Nova Technologies</span>
          </div>
        </div>

        {models.length === 0 ? (
          <div className="claude-home">
            <div className="alert alert-error" style={{ maxWidth: 460 }}>
              No AI providers are currently live. Go back to <strong>Portal → Providers &amp; Models</strong>{' '}
              to enable a provider.
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="claude-home">
            <div className="claude-greeting">
              <div className="brand-mark lg">
                <img src="/vnt-logo.png" alt="Verve Nova Technologies" />
              </div>
              <h1>What&apos;s on your mind, {firstName}?</h1>
            </div>
            {error && (
              <div className="alert alert-error" style={{ maxWidth: 720, width: '100%' }}>
                {error}
              </div>
            )}
            {composerUI}
          </div>
        ) : (
          <>
            <div className="chat-messages">
              <div className="chat-messages-inner">
                {messages.map((m) => (
                  <div key={m.id} className={`msg ${m.role}`}>
                    <div className="msg-meta-row">
                      <div className="msg-role">
                        {m.role === 'user' ? 'You' : `Verve Nova AI${m.model_slug ? ` · ${m.model_slug}` : ''}`}
                        {m.mode && m.mode !== 'normal' ? ` · ${m.mode.replace('_', ' ')}` : ''}
                      </div>
                      {m.role === 'assistant' && <CopyButton text={m.content} />}
                    </div>

                    {m.reasoning && (
                      <details className="reasoning-box">
                        <summary>Thinking process</summary>
                        <pre>{m.reasoning}</pre>
                      </details>
                    )}

                    <div className="msg-bubble">
                      <MessageBody content={m.content} />
                    </div>

                    {m.redacted_secret && (
                      <div className="alert alert-info" style={{ margin: 0, padding: '6px 10px', fontSize: 12 }}>
                        Potential secret/API key detected and auto-redacted before sending.
                      </div>
                    )}

                    {m.sources?.length > 0 && (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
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
                ))}

                {sending && (
                  <div className="msg assistant">
                    <div className="msg-role">Verve Nova AI</div>
                    <div className="msg-bubble" style={{ color: 'var(--text-muted)' }}>
                      {mode === 'deep_search'
                        ? 'Researching across web sources…'
                        : mode === 'web_search'
                        ? 'Searching the web…'
                        : mode === 'thinking'
                        ? 'Thinking step by step…'
                        : mode === 'plan'
                        ? 'Drafting action plan…'
                        : 'Generating response…'}
                    </div>
                  </div>
                )}

                {error && <div className="alert alert-error">{error}</div>}
                <div ref={endRef} />
              </div>
            </div>

            <div className="chat-composer" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              {composerUI}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
