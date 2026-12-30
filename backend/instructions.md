# FraudSOS — WhatsApp Complaint Conversation Lifecycle

## Task for the coding agent

The current FraudSOS backend already works. Your task is to fix the conversation lifecycle and make every WhatsApp interaction follow the deterministic flow defined below.

First analyze the existing `backend/` folder, especially the WhatsApp handler, AI extraction service, OCR/transcription service, language prompts, user/session/complaint MongoDB models, message deduplication and queue, PDF generation, and existing APIs. Reuse working code and existing models wherever possible. Do not rebuild the backend, replace working AI models, add an unnecessary AI framework, or redesign the frontend. Preserve existing API contracts and dashboard compatibility. Adapt the names in this document to the actual codebase.

The backend, not the LLM, must control the conversation state and completion conditions. The LLM should extract data and render natural-language questions and summaries, not decide which workflow runs or finalize a complaint by itself.

## 1. Required conversation flow

```mermaid
flowchart TD
    A[First incoming message: text, image or voice] --> B[Start a new session and preserve initial content]
    B --> C[Ask user to select language]
    C --> D[Save selected language for this session]
    D --> E[Ask service: New complaint or Track older complaint]
    E -->|New complaint| F[Ask user to explain the problem]
    F --> G[Normalize evidence and extract all available details]
    G --> H{Any relevant required fields missing?}
    H -->|Yes| I[Ask for missing details as one concise list]
    I --> J[Receive text, voice or screenshot]
    J --> G
    H -->|No| K[Send complaint summary and ask whether changes are needed]
    K -->|Yes| L[Ask user to provide corrections]
    L --> G
    K -->|No / explicitly confirmed| M[Finalize one internal complaint]
    M --> N[Generate and send simple complaint form]
    N --> O[End session]
    E -->|Track older complaint| P[Find user's previous complaints]
    P --> Q[Show selected complaint and status]
    Q --> O
    O -->|Next incoming message| B
```

Every unfinished conversation also has a 20-minute inactivity deadline. At expiration, terminate that session and mark its unconfirmed draft abandoned. The next inbound message starts a fresh session at language selection, not where the expired session stopped.

## 2. States and transitions

Use a persisted finite-state machine, with one active session per verified WhatsApp sender.

| State | Backend action | Valid transition |
|---|---|---|
| `SELECT_LANGUAGE` | Show a numbered language menu; preserve initial evidence | `SELECT_SERVICE` |
| `SELECT_SERVICE` | Ask for one of two services | `COLLECT_DESCRIPTION` or `TRACK_COMPLAINT` |
| `COLLECT_DESCRIPTION` | Ask user to describe the fraud; process existing initial evidence | `COLLECT_MISSING` or `REVIEW_SUMMARY` |
| `COLLECT_MISSING` | Show remaining relevant fields as a list; merge new details | Remain here or transition to `REVIEW_SUMMARY` |
| `REVIEW_SUMMARY` | Present summary of latest draft and ask if anything needs changing | `COLLECT_CORRECTIONS` or `FINALIZING` |
| `COLLECT_CORRECTIONS` | Ask for corrections, extract and validate changes | `COLLECT_MISSING` or `REVIEW_SUMMARY` |
| `TRACK_COMPLAINT` | Find user's previous complaints and display chosen result | `COMPLETED` |
| `FINALIZING` | Atomically finalize confirmed revision, generate and deliver form | `COMPLETED` after successful delivery or durable delivery scheduling |
| `COMPLETED` | Terminal; no further mutation from ordinary inbound messages | Next message creates separate session |
| `EXPIRED` | Terminal; mark unfinished draft abandoned and clear active session | Next message creates separate session |

A session can also have a terminal `CANCELLED` state if an explicit cancel command is supported. Do not introduce extra menu steps unless necessary.

Validate all transitions in application code. Invalid input must trigger a helpful localized retry without losing the current draft or advancing state. Do not ask the LLM to interpret ordinary numeric selections.

## 3. Step-by-step user experience

### Step 1 — Start session and select language

Whenever a user sends a message and there is no active unexpired session (including after successful completion), start a new session.

Their first incoming message may be "Hi", a description of the fraud, a screenshot, or a voice note. Preserve it as initial intake content associated with this new session. Do not lose the evidence just because the user has not selected a language yet.

Send the default language menu:

> Welcome to FraudSOS.
>
> Please select your preferred language:
> 1. English
> 2. తెలుగు (Telugu)
> 3. தமிழ் (Tamil)
> 4. हिन्दी (Hindi)
> 5. ಕನ್ನಡ (Kannada)
>
> Reply with the number of your choice.
>
> If you have just experienced financial cyber fraud, immediately contact your bank and call 1930. Do not wait for this chat to finish.

Preserve the existing language order if already defined in the repository. Store the selected language in the session, not as a permanent bypass of the language step. The next complaint or tracking cycle must ask for language again.

Accept valid menu number or unambiguous language name. A new image/voice/text description received before a valid selection should be buffered and the menu repeated; it must not be misinterpreted as a language.

### Step 2 — Select service

After setting the selected language, send a localized menu:

> How can I help you?
>
> 1. Register a new complaint
> 2. Track an older complaint

Use numbered text replies for the existing WhatsApp integration. Do not depend on deprecated native button/list sending in whatsapp-web.js, introduce another provider, or require new credentials for this change.

Handle the menu deterministically. Invalid selections repeat the service menu in the chosen language. Do not create a new complaint record merely because the session was opened or the language was selected.

### Step 3 — Collect incident description

If the user selects 1:

> Please briefly explain what happened. You can send a text message, voice note, or a screenshot of the transaction or conversation.

Use the working existing OCR and voice transcription services. Text is passed directly to extraction. Combine substantive initial content from step 1 with any newly received evidence. Ignore menu replies and greetings as complaint facts.

If the initial evidence already provides a meaningful description/details, acknowledge and process it without requiring the user to resend it. The incident description may still require clarification.

Create an unconfirmed draft or reuse the existing draft representation, associated exclusively with this session. Do not count it as a completed complaint.

### Step 4 — Extract data and request missing details

AI extracts all available information into the existing complaint schema, preserves original-language evidence, and returns structured proposed field updates. Reuse the existing AI model, structured output and schema validators.

Backend computes missing fields from its validated persisted draft. Null, empty strings, whitespace-only strings, invalid values and absent properties count as missing when relevant. Zero and false are not automatically missing. Optional or non-applicable fields must not block completion.

Example data gathered:
- Fraud category: Job offer scam
- Amount lost: INR 15,000
- Payment method: UPI
- Transaction date: 29 December 2026
- Victim name: missing
- Bank name: missing
- Transaction reference: missing

Reply in the selected language with a single concise list of currently missing items, rather than asking one question at a time:

> I've collected your fraud details. Please provide:
> 1. Your name
> 2. Bank/payment provider name
> 3. UPI transaction ID, if available
>
> You can send everything in one text message or voice note. If a detail is not available, tell me which one.

Accept multiple details in one input, including free-form text, a voice note or supporting screenshots. Merge only new, validated values; never overwrite known values with null. Recompute missing fields after each update and ask only for the remaining ones. Do not ask again for fields already supplied unless conflicting or unclear.

Keep optional suspect details and payment-specific fields conditional. A user who does not know an unavailable transaction reference should be able to explicitly mark it unknown where the existing complaint rules permit; never invent a value. If an essential detail cannot be provided, explain the limitation and permit partial draft review or cancellation according to the existing validation policy; do not label incomplete information verified.

### Step 5 — Summary and correction loop

When missing-field validation is satisfied, send a readable summary of the current validated draft. Include all material gathered details, explicit unknowns where appropriate, and avoid exposing unnecessary sensitive details.

Example:

> *Complaint Summary*
>
> Name: Test User
> Type: Job offer scam
> Amount lost: ₹15,000
> Payment method: UPI
> Bank: Test Bank
> Transaction ID: DEMO12345
> Incident date: 29 December 2026
> Description: A person promised a job and requested an advance payment.
>
> Do you want to make any changes?
> 1. Yes, make changes
> 2. No, confirm and generate complaint

Interpret replies in context: 1/Yes means correction, not confirmation; 2/No explicitly confirms the displayed summary. Support unambiguous localized equivalents; if ambiguous, ask again. If the user provides a substantive correction directly instead of selecting 1, accept it as a correction, not as confirmation.

If Yes:
1. Ask the user to explain the changes via text or voice (also allow evidence images).
2. Extract only the corrected details, handle contradictions and preserve unchanged data.
3. Validate and update the draft; recompute missing fields.
4. If any required information is missing, return to Step 4.
5. Otherwise send a refreshed full summary and the same Yes/No question.
6. Repeat until the user explicitly confirms the latest revision.

Do not generate the final complaint before confirmation. Every data change invalidates any earlier review confirmation. Link confirmation to the exact displayed draft revision and sender.

### Step 6 — Confirm, generate, deliver, end

If No/Confirm is received while reviewing the latest summary:

1. Atomically claim finalization for this session and validated draft revision.
2. Finalize exactly one internal complaint record with a stable internal ID.
3. Generate a simple readable complaint form from the confirmed database values using the existing PDF generator (or a minimal PDF with the existing library if necessary).
4. Include internal complaint ID, date, victim information, incident narrative, financial details, available suspect details, and evidence references. Keep it a straightforward summary, not a new elaborate document format.
5. Send it to the same verified WhatsApp user as a PDF/document, together with an acknowledgement such as:

   > Your FraudSOS complaint draft is ready.
   >
   > Reference: FS-DEMO-0001
   >
   > Your complaint form has been generated and is available on the FraudSOS dashboard. Use it to assist your official cybercrime report at cybercrime.gov.in or through 1930.

6. Mark the conversation terminal and clear the active session pointer. Keep an immutable history of the completed complaint.
7. Treat every subsequent unique incoming message as the beginning of a separate cycle, even if it is simply "thank you", an image, or another voice message.

The output is an internal FraudSOS complaint draft, not proof of government registration, a government reference number, an FIR, or a recovery guarantee.

If PDF creation or WhatsApp delivery fails, persist failure/retry state independently and retry with the same complaint ID. Do not generate duplicates or restart finalization. Once finalization is committed and form delivery is durably scheduled, subsequent incoming messages must not mutate the confirmed complaint. Preserve a clear distinction between confirmed, PDF ready and delivered.

### Step 7 — Track older complaint

If the user selects service 2, do not create a new complaint or run the intake agent unnecessarily.

1. Query historical confirmed complaints owned by the verified sender.
2. If none exist, send a localized "No previous complaints found" message and end that tracking session.
3. If one exists, show its internal reference, category, date, amount and actual saved status, plus appropriate PDF access when ready.
4. If multiple exist, show a short numbered list, including references and status. Let the user select a complaint number/reference. Validate selections and ownership; paginate if needed.
5. Display that complaint's actual status and summary. End the tracking session after delivering the selected result.
6. The next new inbound message again starts language selection.

Only report statuses actually stored/verified; do not invent official status, recovered funds or bank/police actions. Never expose another sender's complaint based on a guessed reference or phone number.

## 4. Twenty-minute inactivity timeout

Implement exactly 20 minutes of inactivity per active conversation, not a 20-minute maximum duration for a complaint.

- Persist `lastUserActivityAt` and `expiresAt = lastUserActivityAt + 20 minutes` in MongoDB. Use server-received UTC timestamps. Every accepted unique inbound message in an active session renews the deadline, including corrections and invalid menu inputs. Bot replies, background jobs and duplicate messages do not renew it.
- On every inbound message, before dispatching it, check whether the active session has expired. If `now >= expiresAt`, atomically close the old session and start a fresh session for the new inbound message.
- Also implement a periodic cleanup worker (e.g. every 30–60 seconds) to transition inactive sessions to `EXPIRED`. Use persisted time and atomic conditional updates to avoid races with newly arrived messages. Expiration logically occurs at the deadline, even if the worker runs shortly after it.
- Do not use only in-memory setTimeout; deadlines must survive server restarts. A MongoDB TTL index alone is not suitable for the required state transition, and do not configure a TTL that deletes the complaint audit history.
- Mark unconfirmed drafts as `ABANDONED` or equivalent. Detach them from active intake and exclude them from completed complaint counts. Retain only the data permitted by the existing private retention policy; no automatic hard delete of confirmed complaints.
- Optionally send one localized expiration notice if existing delivery policy permits, but never allow it to delay cleanup or trigger a new session. Default: next inbound message restarts the flow; unsolicited expiration notifications are not required.
- A timely message being processed must not be erroneously expired during extraction. Refresh activity atomically when accepting the message; handle long-running AI results with session ID/revision guards. If a session genuinely expires before the result returns, discard stale mutations. Do not allow expired workers to send follow-up prompts to a newer conversation.
- Once the user has confirmed and the backend has atomically committed finalization, do not abandon the confirmed complaint merely because PDF delivery is slow. Track delivery separately.
- Apply the same session timeout to language selection, service selection and tracking as well as unfinished complaint intake. Make the 20-minute value configurable for tests but default to 20 minutes.

Example:
- 10:00 AM: user starts session.
- 10:10 AM: user sends details. Deadline becomes 10:30 AM.
- 10:30 AM: if no additional message, session expires.
- 10:35 AM: user sends a message. A new language selection begins; the old incomplete draft is not resumed.

## 5. Data and concurrency requirements

Adapt existing persistent schemas, not duplicate them unnecessarily. Suggested session fields:

```js
{
  sessionId: String,
  userId: ObjectId,
  senderPhone: String,
  state: String,
  language: String,
  serviceType: String, // NEW_COMPLAINT or TRACK_COMPLAINT
  draftComplaintId: ObjectId,
  initialEvidenceIds: [ObjectId],
  draftRevision: Number,
  reviewedRevision: Number,
  trackingSelection: null, // store bounded, owned complaint choices if needed
  lastUserActivityAt: Date,
  expiresAt: Date,
  createdAt: Date,
  endedAt: Date,
  terminationReason: String
}
```

- Distinguish a WhatsApp sender/user identity from a session (one user can have many sessions and complaints).
- Enforce at most one active session per sender through an atomic operation and database uniqueness as appropriate. Support per-sender message serialization and persistent provider-message deduplication.
- Assign each accepted inbound message to one session. Guard updates with session ID, expected state and revision; stale AI responses cannot mutate a completed or unrelated draft.
- Update draft fields safely and preserve provenance. Store conversation history within its originating session; never include another complaint's evidence in a new agent prompt.
- Persist state transitions, timestamps and complaint ownership. Avoid a destructive migration. Handle pre-existing active drafts explicitly; if migration is needed, preserve data and document it.
- Reuse existing phone normalization, consent, redaction, secret handling and access controls. Never request OTP, PIN, passwords, CVV, full card details, or other unnecessary secrets. Do not log or expose real evidence or sensitive transcripts.
- Only forward complaint descriptions/data to AI, not deterministic menu replies.
- No new external AI service, paid API or portal automation is needed.

Suggested processing logic (adapt to the existing code):

```js
async function handleIncoming(message) {
  // Existing filters, verified sender resolution, demo allowlist and dedupe.
  // Under per-sender serialization:
  // 1. Resolve active session; atomically expire it if deadline reached.
  // 2. If none, create session with buffered initial message, send language menu, return.
  // 3. Otherwise associate message and refresh inactivity deadline.
  // 4. Dispatch to handler for persisted session.state.
  // 5. Validate state/revision and save transition plus outgoing response.
  // 6. Deliver response with existing bounded retry/outbox mechanism.
}
```

A new session must never treat its first incoming message as a response to an earlier menu. Persist menu state before sending replies. If already supported, reuse the existing durable outbox; otherwise implement enough recovery to avoid duplicate complaint creation and detect undelivered responses.

## 6. Example happy-path chat

**User:** sends payment screenshot

**FraudSOS:** Welcome. Please select a language (1–5). Also reminds user to call 1930 and contact bank promptly.

**User:** 1

**FraudSOS:** How can I help you? 1. Register a new complaint / 2. Track an older complaint.

**User:** 1

**FraudSOS:** Please explain what happened. You can use text or voice. I have received your screenshot.

**User:** [voice message explaining job scam]

**FraudSOS:** Please provide the following missing details: 1. Your name 2. Bank name 3. Fraudster contact details, if available.

**User:** My name is Test User. Test Bank. I don't know the fraudster's number.

**FraudSOS:** [shows complete validated summary and unknown suspect number]. Do you want to make changes? 1. Yes / 2. No, confirm.

**User:** 1

**FraudSOS:** Please tell me what needs to change.

**User:** The amount was actually 15000.

**FraudSOS:** [shows updated summary]. Do you want to make changes? 1. Yes / 2. No, confirm.

**User:** 2

**FraudSOS:** Complaint draft generated. Reference FS-DEMO-0001. [PDF document].

**Session:** COMPLETED

**User (later):** Hi

**FraudSOS:** Welcome. Please select a language (1–5).

## 7. Acceptance tests

Before declaring success, add or update automated tests using mocked AI, WhatsApp, database test fixtures and an injectable clock where appropriate. Use synthetic screenshots/voice recordings for integration tests.

- New text, image and voice inputs all begin with language selection and preserve substantive initial evidence.
- Language is required on every new cycle, including returning users.
- Language selection and service menu are handled by backend without AI calls; invalid inputs stay in the same state.
- New complaint path accepts text/voice/media and merges extracted values.
- Every missing-field reply lists the remaining items together; multiple fields can be supplied in one message. Already collected fields are not re-requested without reason.
- Null or absent updates do not erase data; conditional/unknown fields are handled correctly.
- Summary shows gathered details and explicitly asks about corrections.
- Yes stays in correction loop; the updated summary must be explicitly confirmed again.
- No/confirm creates one complaint and one form. No final complaint exists before confirmation. Duplicate message or confirmation does not create another complaint.
- The next unique inbound message after completion starts language selection and creates a separate session; old data is not inherited.
- Tracking works for zero, one, and multiple historical complaints; unauthorized references cannot leak data. Tracking does not create complaints and ends its own session.
- At 19m59s of inactivity the conversation can continue; at 20m00s it expires. A valid new message renews the deadline. Duplicate messages do not renew it.
- Timeout works after restart and under concurrent cleanup/inbound activity. Expired partial drafts are marked abandoned, not completed; fresh messages start over.
- A delayed AI result from an expired/completed session cannot modify the new session.
- AI/DB/PDF/WhatsApp errors preserve correct state and avoid duplicate complaints; finalized complaints survive delivery retries.
- Existing dashboard and API behavior remain compatible; finalized and abandoned drafts are counted correctly.
- Run existing lint/build/test scripts and report actual results. Do not claim live WhatsApp/API tests passed unless executed.

## 8. Deliverables

Implement the changes in the existing project. Update relevant tests, environment example (if introducing a timeout setting), and backend documentation.

At completion, give the owner:
1. A brief explanation of the previous lifecycle problem and how the new state machine solves it.
2. Changed files and any non-destructive database migration/index steps.
3. Actual automated test results and any live testing that still requires the owner.
4. Exact commands to restart the backend and test the complete chat flow.
5. Any limitations, especially privacy, unsupported interactive buttons and unofficial WhatsApp automation.

Do not require new API keys, new paid services, a frontend redesign or deployment just to implement this lifecycle. Inspect the repository and use the existing working integrations. If any information is genuinely missing, ask the owner before making destructive changes.

**Definition of done:** each unique initial message opens a fresh language-selection session; service choice leads to a correct intake or tracking path; the AI collects and updates facts while the backend controls the state; only the latest user-confirmed summary creates a single complaint and form; the session terminates after completion or after 20 minutes of inactivity; new messages never accidentally reopen an ended complaint.
