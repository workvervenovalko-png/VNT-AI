# VNT-AI — Verve Nova Technologies Private Enterprise AI

Dedicated private enterprise AI portal and OpenAI-compatible gateway built by **Verve Nova Technologies**.

## Features
- **Admin & Employee Portal** — Role-based login, employee CRUD (create/disable/reset password/delete), department-scoped access.
- **Personal API Keys (Max 2 per Employee)** — SHA-256 hashed storage, rename/revoke, real-time request & token usage monitoring.
- **Dedicated `/chat` Workspace** — Clean light-theme chat interface with conversation search, file/image uploads, Thinking, Plan, Web Search, and Deep Search modes.
- **Dynamic Providers & Models** — Manage Groq, Google Gemini, Docker/Local (`llama.cpp` / `Ollama`), and OpenAI-compatible endpoints (including AWS Bedrock via LiteLLM) directly from the Admin UI with encrypted API keys.
- **VS Code Agentic Coding Gateway (`/v1`)** — OpenAI-compatible endpoint for Roo Code, Cline, and Continue with SSE streaming and usage logging.
- **Security** — Automatic secret redaction in prompts, department-scoped Knowledge Base (RAG), and full audit logs.

## Quick Start
```bash
npm install
npm run build
npm start
```
The portal runs on `http://localhost:3020` (dedicated chat at `/chat`, OpenAI-compatible API at `/v1`).
On first boot, `.env` and `data/initial_admin_credentials.txt` are generated automatically (both are gitignored).
