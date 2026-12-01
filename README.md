# Maya: Voice AI Receptionist

A real-time voice AI receptionist for a (fictional) IT company, NovaTech Solutions. Callers speak naturally; Maya finds the right employee, answers company questions, books meetings in Google Calendar, and takes messages, with **hard safety gates** so the AI can't book or save anything the caller didn't actually say and agree to.

## What it does

| Caller says | Maya does |
|---|---|
| "I have a billing problem" | Finds the right person (Finance) from the staff directory |
| "Where's your office? Is there parking?" | Answers from official company info |
| "Book a demo with sales tomorrow" | Describes free periods, checks the exact time, reads back all details, books only after a spoken "yes" |
| "Can I leave a message for HR?" | Takes name, number and message, reads back, saves to the database |
| "Give me Priya's personal number" | Refuses: private data never reaches the AI |

## Architecture

```
Caller (browser / phone)
   │ audio (LiveKit, WebRTC)
   ▼
┌─────────────────────────── agent.mjs ───────────────────────────┐
│ VAD (Silero) → STT (Deepgram nova-3) → LLM (Gemini 2.5 Flash)    │
│                                          │        → TTS (Deepgram)│
│                                          ▼                        │
│                               tools.mjs (6 tools, per call)       │
└──────────────┬───────────────────────┬────────────────────────────┘
               ▼                       ▼
   Google Calendar API          Supabase (PostgreSQL)
   (service account, events     employees  (read, public columns only)
    labelled per employee)      messages   (insert/update, never delete)
```

| File | Role |
|---|---|
| `agent.mjs` | Voice pipeline and turn-taking settings |
| `maya.mjs` | Brain, instructions, per-call setup (shared by voice and text tests) |
| `tools.mjs` | The 6 tools and all hard safety gates |
| `slots.mjs` | Free-slot finder (overlap test, office hours, weekends, past times) |
| `calendar.mjs` | Google Calendar via service account (least-privilege `calendar.events` scope) |
| `db.mjs` | Supabase: staff directory (with offline cache) and messages |
| `latency.mjs`, `latency-report.mjs` | Response-time measurement |
| `messages.mjs` | Staff tool to read / mark messages |

## Tools

| Tool | Type | Notes |
|---|---|---|
| `find_employee` | Read | Matches the caller's need against each employee's responsibilities |
| `company_faq` | Read | Fixed topics only (`z.enum`) |
| `check_availability` | Read | The **code** decides if a time is free, not the AI |
| `prepare_booking` | No write | Validates everything, returns the read-back |
| `confirm_booking` | Write | Hard yes-gate, re-checks the slot, saves an audit trail |
| `take_message` | Write | Name and number must come from the caller's own words |

## Safety design

| Risk | Guardrail | Type |
|---|---|---|
| Leaking private data | DB query selects public columns only; `personal_phone` never leaves Postgres | Hard |
| Booking without consent | `confirm_booking` checks the caller spoke **after** the read-back and their words are a yes ("No, wait" is refused) | Hard |
| AI inventing details | Name, company and phone number must appear in the caller's transcript (allow-list); placeholders like `[name]` rejected | Hard |
| Fake employees / bad input | Employee-id enum built from the database each call; zod on every input | Hard |
| Double booking | Slot re-checked right before writing | Hard |
| Claiming false success | Tool results start with "NOT booked/saved"; rule: never claim success without "Booked:" | Soft + clear signals |
| AI deleting data | Database grants: no `delete` on messages, read-only on employees | Hard |
| Bad tone / long replies | Instructions: one question per reply, natural times, no markdown | Soft |

Every booking's calendar entry includes the caller's exact confirming words (e.g. `Caller confirmed: "Yes, please."`).

## Results

**Latency** (caller stops talking → Maya starts speaking, measured per reply):

| | Median | p90 |
|---|---|---|
| Before tuning | 4.3 s | 6.4 s |
| After tuning | **2.5 s** | **3.0 s** |

The bottleneck was turn detection: with a 4 s max wait, the turn detector often waited the full limit after short answers. Capping it at 1.5 s and switching from a reasoning model to Gemini 2.5 Flash cut median latency by 42% and p90 by 53%.

**Tests:** `npm test` runs 19 deterministic gate tests (privacy, schemas, booking gate, message gate): **19/19 pass**. `npm run test:conversation` and `npm run test:message` run full scripted conversations through the real brain and tools by text.

## Lessons from testing

- A partial tool result (first 6 free times) made the AI believe later times were busy. **Give the AI the whole truth, let it choose what to say.**
- The AI once told a caller "you're booked" when the code had refused. Hard gates held; fixed by making refusals unambiguous.
- A small reasoning model spoke its own notes ("(Waiting for caller's answer)") and repeated itself; switching to a chat model fixed it.
- Soft rules ("only book after yes") failed repeatedly; only code-enforced gates were reliable.

## Setup

Requires Node.js 22+ and accounts for LiveKit Cloud, Deepgram, Google Cloud (Calendar API + service account) and Supabase.

1. `npm install`
2. Create `.env` (never commit it):
   ```
   LIVEKIT_URL=wss://...
   LIVEKIT_API_KEY=...
   LIVEKIT_API_SECRET=...
   DEEPGRAM_API_KEY=...
   GOOGLE_CALENDAR_ID=...@group.calendar.google.com
   SUPABASE_URL=https://<project>.supabase.co
   SUPABASE_KEY=sb_secret_...
   ```
3. Put the service-account key in `google-key.json` and share the calendar with its email ("Make changes to events").
4. In Supabase, create `employees` and `messages` tables (RLS on; grant `select` on employees and `select, insert, update` on messages to `service_role`).
5. `npm start`, then connect from the LiveKit Console / Agents Playground.

## Limitations and next steps

- One shared calendar with per-employee labels; production would use each employee's own calendar.
- Spoken confirmation can't be cryptographically verified; an SMS/email confirmation link would be stronger.
- Latency is measured server-side; network to the caller adds ~100-200 ms.
- Next: real phone number (SIP), human call transfer, multilingual (Hindi) support, staff dashboard for messages.
