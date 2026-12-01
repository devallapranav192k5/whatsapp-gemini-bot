<div align="center">

# ⚡ DispatchAI
### Autonomous Event-Driven Emergency Triage & Dispatch Engine for Home Services

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express.js](https://img.shields.io/badge/Express.js-REST%20API-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB Atlas](https://img.shields.io/badge/MongoDB-Atlas-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com/atlas)
[![Redis & BullMQ](https://img.shields.io/badge/Redis-BullMQ%20Queue-DC382D?style=for-the-badge&logo=redis&logoColor=white)](https://docs.bullmq.io/)
[![Google Gemini](https://img.shields.io/badge/Google%20Gemini-Flash%20LLM-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![Twilio](https://img.shields.io/badge/Twilio-WhatsApp%20%2F%20SMS-F22F46?style=for-the-badge&logo=twilio&logoColor=white)](https://www.twilio.com/)
[![Render](https://img.shields.io/badge/Deployed-Render-46E3B7?style=for-the-badge&logo=render&logoColor=black)](https://render.com/)

**24/7 AI-powered emergency intake, structured JSON extraction, predictive technician loadouts, and real-time multi-tenant dispatch telemetry.**

[Live Command Center](https://whatsapp-gemini-bot-hzz5.onrender.com/dashboard) · [System Architecture](#-system-architecture--data-flow) · [Tech Stack Rationale](#-technology-stack--architectural-rationale) · [Setup & Deployment](#-getting-started)

</div>

---

## 📌 Overview

Home service contractors (plumbing, HVAC, electrical) lose high-value emergency revenue ($500–$2,000+ per job) when inbound customer calls go unanswered after hours or while technicians are on-site. Traditional answering services lack technical triage capability, and rigid rule-based chatbots fail when panicked homeowners send unstructured messages.

**DispatchAI** solves emergency lead leakage through an asynchronous, event-driven B2B SaaS platform:
* **Autonomous Agent ("Sarah"):** Engages customers instantly via WhatsApp/SMS, evaluates emergency severity, extracts service addresses, and secures commitment on a **$199 emergency dispatch fee**.
* **Zero-Drop Queue Architecture:** Decouples Twilio webhook ingestion from downstream LLM latency using **Redis + BullMQ**, guaranteeing sub-100ms webhook acknowledgments and automatic retries during upstream API spikes.
* **Real-Time Operational Visibility:** Streams structured job tickets, predictive tool loadouts, and live revenue analytics into a dark-mode **Client Command Center** (`/dashboard`) and a global **God-Mode Root Monitor** (`/pranav-admin`).

---

## 🚀 Core Engineering Capabilities

| Capability | Technical Implementation | Business Impact |
| :--- | :--- | :--- |
| **Asynchronous Webhook Decoupling** | Express `/webhook` returns `HTTP 200 OK` immediately and enqueues raw payloads into BullMQ backed by Redis (`noeviction`). | Eliminates Twilio webhook timeouts and absorbs concurrent emergency spikes without dropping leads. |
| **Zero-Shot Intent & Noise Filtering** | Gemini LLM classifies incoming text into `CRITICAL_EMERGENCY`, `FOLLOW_UP`, or `CASUAL_NOISE` before database writes. | Filters out conversational closing messages (e.g., *"Thanks!"*) to prevent ticket duplication and database bloat. |
| **Predictive Technician Loadout** | LLM analyzes physical failure descriptions and attaches required equipment lists (e.g., *Submersible Pump, Shop Vac, Pipe Wrenches*). | Equips field technicians before arrival, reducing diagnostic delays and return trips. |
| **Multi-Tenant Zero-Trust Isolation** | Queries are strictly scoped to indexed `tenant_id` / `organizationId` attributes validated via JWT session claims. | Prevents cross-tenant data leakage across active B2B contractor accounts. |
| **Post-Resolution SEO Autopilot** | Delayed background job triggers an automated Google Review request 2 hours after a ticket is marked resolved. | Converts completed emergency dispatches into local search ranking authority automatically. |

---

## 🏗️ System Architecture & Data Flow

```mermaid
flowchart LR
    Customer([📱 Homeowner<br/>WhatsApp / SMS]) -->|1. Emergency Text| Twilio[☁️ Twilio Telecom API]
    Twilio -->|2. HTTP POST /webhook| Express[⚙️ Node.js / Express Server]
    Express -->|3. Immediate 200 OK| Twilio
    Express -->|4. Enqueue Payload| Redis[(⚡ Redis + BullMQ)]
    Redis -->|5. Consume Job| Worker[🔄 Background Worker]
    Worker <-->|6. Zero-Shot Triage & JSON| Gemini[🧠 Google Gemini Flash]
    Worker -->|7. Atomic Insert| Mongo[(🍃 MongoDB Atlas)]
    Worker -->|8. Dispatch Confirmation| Twilio
    Mongo <-->|9. Scoped REST / Fetch| UI[🖥️ Command Center &<br/>God-Mode Admin UI]
```

### End-to-End Execution Pipeline
1. **Ingestion:** A customer texts an emergency message to the Twilio WhatsApp/SMS line. Twilio forwards the cellular payload via an encrypted `HTTP POST` request to `/webhook`.
2. **Decoupling:** Express parses the URL-encoded body, acknowledges Twilio immediately with `200 OK`, and pushes the job payload onto the Redis BullMQ queue.
3. **AI Extraction:** A background worker consumes the job and prompts Google Gemini to extract structured JSON fields (`intent`, `severity`, `address`, `issueSummary`, `requiredLoadout`).
4. **Persistence:** Validated emergency tickets are written atomically to MongoDB Atlas under the matching contractor `tenant_id`.
5. **Resolution & Sync:** The worker dispatches immediate safety instructions and fee confirmation back to the customer via Twilio while the contractor's `/dashboard` reflects the live ticket and revenue yield.

---

## 🛠️ Technology Stack & Architectural Rationale

| Layer | Technology | Role in System | Why This Choice? |
| :--- | :--- | :--- | :--- |
| **Backend Runtime** | **Node.js & Express.js** | REST API, webhook ingestion, server routing | Non-blocking event loop (`libuv`) handles high-concurrency I/O webhooks with minimal memory overhead. |
| **Message Broker** | **Redis & BullMQ** | Asynchronous job queue & retry engine | Isolates webhook ingestion from external LLM latency and provides exponential backoff on `503` spikes. |
| **Primary Database** | **MongoDB Atlas** | Multi-tenant document persistence | Flexible schema stores dynamic AI-extracted payloads and tenant configurations without rigid migrations. |
| **AI / LLM Engine** | **Google Gemini API** | Intent triage, entity extraction, tool prediction | Sub-second inference latency and reliable structured JSON generation at low per-token cost. |
| **Telecom Layer** | **Twilio Messaging API** | Bidirectional WhatsApp & SMS gateway | Enterprise webhook delivery reliability and programmable outbound messaging. |
| **Frontend & Admin** | **HTML5, Tailwind CSS, EJS** | Client Command Center & Root Monitor | Zero build-step overhead with fast server-rendered views and real-time `fetch()` state updates. |
| **Security & Auth** | **JWT & SHA-512 / AES-256** | Session auth, tenant scoping, admin access | Enforces cryptographic tenant isolation and protects root telemetry behind `MASTER_PASSWORD`. |
| **Cloud Hosting** | **Render** | Web service & background worker hosting | Managed Node.js deployment with continuous GitHub auto-deploys and encrypted secret management. |

---

## 📂 Repository Structure

```text
whatsapp-gemini-bot/
├── server/
│   └── index.js            # Express server, Twilio /webhook handler, BullMQ worker & MongoDB models
├── views/
│   ├── dashboard.ejs       # Client Command Center UI (live revenue, triage queue, predictive loadout)
│   └── admin.ejs           # God-Mode Root Console (/pranav-admin tenant & pipeline telemetry)
├── public/                 # Static client assets & styling
├── package.json            # Dependencies (express, bullmq, mongoose, twilio, @google/generative-ai)
└── README.md               # System documentation
```

---

## ⚙️ Getting Started

### Prerequisites
* **Node.js** `v18.0+`
* **MongoDB Atlas** cluster URI
* **Redis** instance configured with `maxmemory-policy noeviction` (required by BullMQ to prevent job key eviction)
* **Twilio Account** with WhatsApp Sandbox or programmable SMS webhook pointed to `<YOUR_DOMAIN>/webhook`
* **Google AI Studio API Key** for Gemini

### Installation & Local Run

1. **Clone the repository**
   ```bash
   git clone [https://github.com/devallapranav192k5/whatsapp-gemini-bot.git](https://github.com/devallapranav192k5/whatsapp-gemini-bot.git)
   cd whatsapp-gemini-bot
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Configure environment variables**
   Create a `.env` file in the root directory matching your production configuration:
   ```env
   PORT=10000
   MONGO_URI=mongodb+srv://<username>:<password>@cluster.mongodb.net/dispatchai
   REDIS_URL=redis://default:<password>@<redis-host>:<port>
   GEMINI_API_KEY=your_google_gemini_api_key
   TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   TWILIO_AUTH_TOKEN=your_twilio_auth_token
   MASTER_PASSWORD=your_secure_admin_password
   ```

4. **Start the engine**
   ```bash
   npm start
   ```

---

## 🔌 Routes & Interfaces

| Method | Endpoint | Access | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/webhook` | Twilio Webhook | Ingests inbound WhatsApp/SMS payloads (`application/x-www-form-urlencoded`) and enqueues jobs. |
| `GET` | `/dashboard` | Tenant Auth | Renders the contractor Command Center with live tickets, predictive loadouts, and revenue metrics. |
| `GET` | `/pranav-admin` | Root Auth | Renders the God-Mode global SaaS monitoring terminal and acquisition waitlist pipeline. |
| `GET` | `/api/tickets` | JWT Protected | Returns JSON ticket records strictly filtered by the authenticated tenant's `organizationId`. |

---

## 🧪 Verification & Test Matrix

| Test ID | Scenario | Input / Condition | Expected Behavior | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC-01** | Critical Pipe Burst | *"Help! My kitchen sink pipe just burst at 104 Main Street"* | Classifies `CRITICAL_EMERGENCY`, quotes `$199` fee, inserts MongoDB ticket, updates UI. | ✅ Verified |
| **TC-02** | Missing Address State | *"My water heater stopped working"* | Prompts homeowner for service address before finalizing dispatch ticket. | ✅ Verified |
| **TC-03** | Casual Noise Filter | *"Thanks for fixing that earlier!"* | Identifies non-emergency closing message; bypasses ticket creation to prevent DB bloat. | ✅ Verified |
| **TC-04** | Upstream LLM `503` Spike | Gemini API temporary high-demand error | BullMQ catches worker exception and preserves job integrity without dropping webhook. | ✅ Verified |
| **TC-05** | Multi-Tenant Isolation | Tenant A queries `/api/tickets` | Returns only Tenant A documents via `organizationId` filter; Tenant B data inaccessible. | ✅ Verified |

---

<div align="center">
  <sub>Built for autonomous field service operations · Monetized as a $199/mo B2B SaaS</sub>
</div>
