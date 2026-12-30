# FraudSOS — Multimodal AI Complaint Pipeline (Backend)

Stateful, multilingual WhatsApp complaint intake backend powered by **Express.js**, **MongoDB Atlas**, **`whatsapp-web.js`**, **Groq SDK** (OCR + Whisper STT + strict JSON intake agent), and **PDFKit**.

> **Draft Disclaimer:** `CONFIRMED` / `PDF_READY` represents an **internal FraudSOS draft only** — not an official NCRP acknowledgement, FIR, bank freeze, or recovery claim. Always direct victims to **1930** and **https://cybercrime.gov.in**.

---

## Groq Models (Single `GROQ_API_KEY`)

| Function | Env Var | Default Model |
|---|---|---|
| Image OCR | `GROQ_OCR_MODEL` | `qwen/qwen3.8-27b` |
| Speech Transcription | `GROQ_STT_MODEL` | `whisper-large-v3` |
| Intake Agent | `GROQ_AGENT_MODEL` | `openai/gpt-oss-120b` |
| Optional Fallback | `GROQ_AGENT_FALLBACK_MODEL` | *(disabled unless set)* |

On startup, the backend calls `GET /openai/v1/models` to verify configured model IDs without substituting paid models.

---

## Commands

```bash
# Backend
cd backend
npm install
npm test      # Deterministic mocked unit & integration tests (no live keys needed)
npm start     # Start API server + WhatsApp client + terminal QR
npm run dev   # Start with nodemon

# Frontend dashboard (separate terminal)
cd frontend
npm install
npm run dev   # Vite dev server (default http://localhost:5173)
npm run build # Production build
npm run lint  # ESLint check
```

---

## Environment Configuration (`backend/.env`)

Copy `backend/.env.example` to `backend/.env` (never overwrite existing secrets or commit `.env`, `.wwebjs_auth`, `.wwebjs_cache`, or `.generated_pdfs`).

- `MONGODB_URI` — MongoDB Atlas connection string (defaults `dbName` to `fraudsos` if omitted in URI path).
- `API_ADMIN_TOKEN` — Strong bearer token (min 16 chars, e.g. `openssl rand -hex 32`).
- `GROQ_API_KEY` — Single key from <https://console.groq.com/keys>. If absent, server enters degraded mode and preserves drafts safely.
- `DEMO_MODE=true` + `WHATSAPP_ALLOWED_NUMBERS=+91...` — Fail-closed allowlist for demo test numbers.
- `ENABLE_AI_PROCESSING` — Defaults to `true` when `GROQ_API_KEY` is set; set to `false` for store-only mode.
- `MAX_IMAGE_BYTES` (`2097152`), `MAX_AUDIO_BYTES` (`10485760`), `AI_REQUEST_TIMEOUT_MS` (`20000`), `AI_MAX_RETRIES` (`2`).
- `PDF_STORAGE_DIR` (`./.generated_pdfs`).

---

## REST API Endpoints (`/api/v1`)

All protected endpoints require `Authorization: Bearer <API_ADMIN_TOKEN>`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/health` | Public | Liveness check |
| `GET` | `/api/v1/ready` | Public | DB + WhatsApp readiness (`503` if down) |
| `GET` | `/api/v1/ai/status` | Bearer | Safe Groq status & model verification |
| `GET` | `/api/v1/whatsapp/status` | Bearer | WhatsApp connection status |
| `GET` | `/api/v1/users` | Bearer | Paginated users |
| `GET` | `/api/v1/users/:phone` | Bearer | User by URL-encoded E.164 phone |
| `GET` | `/api/v1/users/:phone/session` | Bearer | Active session state & queued evidence |
| `GET` | `/api/v1/users/:phone/conversations` | Bearer | Paginated message history |
| `GET` | `/api/v1/users/:phone/complaints` | Bearer | All complaints for a user |
| `GET` | `/api/v1/complaints` | Bearer | Paginated complaints (`?status=COLLECTING\|AWAITING_CONFIRMATION\|CONFIRMED\|PDF_READY\|DRAFT`) |
| `GET` | `/api/v1/complaints/:id` | Bearer | Complaint detail by ObjectId |
| `GET` | `/api/v1/complaints/:id/evidence` | Bearer | Authorized evidence metadata & redacted excerpts |
| `GET` | `/api/v1/complaints/:id/pdf` | Bearer | Stream downloadable draft PDF (`application/pdf`) |
| `PATCH` | `/api/v1/complaints/:id` | Bearer | Edit allowed draft fields (`409` if finalized) |

### Example `curl` Commands

```bash
curl http://localhost:5000/api/v1/health
curl -H "Authorization: Bearer $API_ADMIN_TOKEN" http://localhost:5000/api/v1/ai/status
curl -H "Authorization: Bearer $API_ADMIN_TOKEN" http://localhost:5000/api/v1/complaints
curl -H "Authorization: Bearer $API_ADMIN_TOKEN" -o draft.pdf \
  http://localhost:5000/api/v1/complaints/<COMPLAINT_ID>/pdf
```

---

## WhatsApp Flow Summary

- **First message:** Immediate localized **1930 / `https://cybercrime.gov.in`** safety guidance + numbered 5-language menu (`1. English` – `5. Kannada`).
- **Queued evidence:** Text, screenshot (OCR), or voice note (Whisper STT) sent before language selection is preserved and resumed automatically after selection.
- **Audio containers:** WhatsApp voice notes (OGG/Opus) are validated by magic bytes and submitted directly to Groq Whisper without FFmpeg.
- **Draft safety:** Conflicts are never silently overwritten; explicit `correction` bumps `draftRevision`; explicit `YES`/`CONFIRM` finalizes once using `idempotencyKey`, generates the PDF, and sends it to the verified originating chat.
- **Commands:** `STATUS`, `NEW`, `RESET` / `LANGUAGE`, `CANCEL` (at confirmation step).
