# 🚀 LTI 1.3 Advantage Tool - Full Stack Template

[![CI](https://github.com/paurushrai/lti-1.3-node-nextjs-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/paurushrai/lti-1.3-node-nextjs-starter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![Next.js](https://img.shields.io/badge/Next.js-14-black.svg)](https://nextjs.org)

A production-ready, secure, and scalable template for building **LTI 1.3 Advantage** tools using **Node.js (Backend)** and **Next.js (Frontend)**.

This project is designed as a starting point for developers who want to integrate custom applications into Learning Management Systems (LMS) like **Canvas**, **Moodle**, **Blackboard**, **D2L Brightspace**, and **Sakai**.

## ✨ Features

- **LTI 1.3 Core Standard**: Implements the full OIDC security handshake.
- **Dynamic Registration**: Supports the LTI Dynamic Registration standard for one-click installation.
- **Microservice Architecture**:
  - **Backend**: Node.js, Express, `ltijs` (Provider), PostgreSQL.
  - **Frontend**: Next.js 14 (App Router), React, Tailwind CSS.
- **Secure Authentication**: Uses the "LTIaaS" token strategy to authenticate the frontend with the backend without relying on 3rd-party cookies (critical for Safari/Chrome privacy sandboxes).
- **PostgreSQL Database**: Persists platform registrations and cryptographic keys.
- **Docker Ready**: Includes `docker-compose` for instant local development.

---

## 🏗 Architecture

The tool is split into two separate applications to decouple the _LTI Security Provider_ from the _User Interface_.

1.  **LTI Server (`/lti-server`) runs on Port 4000**
    - Handles the LTI 1.3 OIDC Login and Launch.
    - Validates JWT signatures from the LMS.
    - Issues a specialized short-lived token (`ltik`) to the frontend.
    - api endpoints (`/api/me`) to serve user context.

2.  **UI Client (`/ui-client`) runs on Port 3000**
    - A standard Next.js application.
    - Receives the `ltik` in the URL query params.
    - Calls the backend APIs using `Authorization: Bearer <ltik>` to get data.

---

## 🚀 Quick Start (Local Development)

### 1. Prerequisites

- Docker & Docker Compose
- Node.js (v18+)
- **Ngrok** (or similar): LTI tools **MUST** run over HTTPS. You cannot develop on `localhost` without a tunnel.

### 2. Clone & Install

```bash
git clone https://github.com/paurushrai/lti-1.3-node-nextjs-starter.git
cd lti-1.3-node-nextjs-starter

# Install dependencies (if you want to run locally without docker for debugging)
cd lti-server && npm install
cd ../ui-client && npm install
```

### 3. Setup Environment Variables

Copy the example environment file for the server.

```bash
cp lti-server/.env.example lti-server/.env
```

Open `lti-server/.env` and update the `LTI_KEY` with a strong random string.

```env
LTI_KEY=YOUR_SUPER_SECRET_RANDOM_STRING_HERE
```

### 4. Start the Tunnel (Critical Step)

Start Ngrok to expose the **Next.js gateway (Port 3000)**. This is the single
public entry point: the LMS hits `/lti/*` on the tunnel and Next.js proxies those
requests to the backend, while `/api/*` calls are proxied the same way.

```bash
ngrok http 3000
```

_Take note of your https URL (e.g., `https://abcd-123.ngrok-free.app`)._

Update `lti-server/.env` with your Ngrok URL. Set **both** variables to the same
tunnel URL — `UI_URL` is where the backend redirects after launch, and
`SERVER_URL` is the base URL advertised during Dynamic Registration:

```env
UI_URL=https://abcd-123.ngrok-free.app
SERVER_URL=https://abcd-123.ngrok-free.app
```

### 5. Run with Docker

```bash
docker-compose up --build
```

- **Frontend (gateway)**: `http://localhost:3000` (and your Ngrok URL)
- **Backend**: `http://localhost:4000`
- **Database**: PostgreSQL on host port `5435` (container port `5432`)

---

## 🔌 LMS Configuration

You can register this tool in your LMS using **Dynamic Registration** (easiest) or **Manual Configuration**.

### Option A: Dynamic Registration (Canvas / Moodle 4.0+)

1.  **Registration URL**: `https://<your-ngrok-domain>/lti/register`
2.  Paste this URL into the "Dynamic Registration" field in your LMS.
    - **Canvas**: Admin > Developer Keys > + Account > LTI 1.3 > "Method: Dynamic Registration".
    - **Moodle**: Site Admin > Plugins > External Tool > Manage Tools > Paste URL in "Tool URL".
3.  The tool will automatically exchange keys and configure itself.
4.  Refresh the page, and the tool is ready to use!

### Option B: Manual Configuration

If your LMS doesn't support dynamic registration:

1.  **Login URL**: `https://<your-ngrok-domain>/lti/login`
2.  **Redirect URI**: `https://<your-ngrok-domain>/lti/launch`
3.  **Deep Linking URL**: `https://<your-ngrok-domain>/lti/deeplink` (optional)
4.  **Public Keys (JWK)**: `https://<your-ngrok-domain>/lti/keys`

After creating the key in the LMS, you must tell the **LTI Server** about it. You can do this by setting the ENV variables in `docker-compose.yml` or `.env` and restarting the server:

```env
LMS_ISSUER_URL=https://canvas.instructure.com
LMS_CLIENT_ID=10000000000001
LMS_AUTH_URL=https://canvas.instructure.com/api/lti/authorize_redirect
LMS_TOKEN_URL=https://canvas.instructure.com/login/oauth2/token
LMS_KEYSET_URL=https://canvas.instructure.com/api/lti/security/jwks
```

---

## Canvas Document Processor

Enable Canvas's Document Processor feature and add the `ActivityAssetProcessor`
placement to the existing LTI key. Use `LtiDeepLinkingRequest` and set its
target link URI to the tool's existing `/lti/launch` URL. Grant these scopes:

- `https://purl.imsglobal.org/spec/lti/scope/noticehandlers`
- `https://purl.imsglobal.org/spec/lti/scope/asset.readonly`
- `https://purl.imsglobal.org/spec/lti/scope/report`

From a Canvas text-entry or file-upload assignment, choose **Add Document
Processing App**, select **Writing Fingerprint**, and save the assignment.
When a student submits in Canvas, the tool verifies the signed submission
notice, fetches the document, and posts a report to the assignment's
**SpeedGrader** panel. Report previews are visible to instructors and carry
zero priority. **View Report** opens a signed LTI launch with additional detail.
The tool stores report summaries in its PostgreSQL database.

### Supabase course and submission records

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the root `.env` used by
Docker Compose. Keep the secret key on the server only. In the Canvas LTI
developer key, enable **Can retrieve user data associated with the context the
tool is installed in** for Names and Roles Provisioning (NRP). Add
`canvas_course_id=$Canvas.course.id` as a custom field.

On the first instructor course launch or Document Processor attachment, the
server reads every NRP roster page, upserts active learners into `students`,
and marks the linked `courses` row onboarded after the roster is saved. A
failed roster fetch leaves the course incomplete so a later launch can retry.
A signed submission notice also registers a learner added after onboarding.
New submissions for assignments with the Document Processor attached are
recorded from signed Canvas notices. Each asset is linked to its course,
student, assignment, and submission ID; retries upsert the same record. The
record includes word count but does not store the essay text. `embedding`
remains null until inference is connected. The existing example model output
and report flow remain available. Existing Canvas submissions are not
backfilled automatically.

The current model is a test stub. The report shows a demo score when Supabase
has matching writing history, or a test status when history is unavailable.
The processor supports Canvas text entries, TXT, text-based PDFs, and DOCX
files up to 5 MB and 16,000 extracted characters.

Canvas must be able to reach the tool's public keys and
`/lti/document-processor/notices` endpoint. The notice URL defaults to
`SERVER_URL` plus that path. In a local Docker setup,
`DOCUMENT_PROCESSOR_NOTICE_URL` can point to the exact address Canvas reaches.
`CANVAS_LTI_SERVICE_ORIGIN` allows a Canvas service origin when it differs
from the registered OAuth endpoints, and `CANVAS_ASSET_STORAGE_ORIGIN` allows
a separate HTTPS origin for signed asset download redirects.

## 🛠 Development Guide

### The "LTIaaS" Token Flow

This template uses a "Stateless" approach for the UI:

1.  **Launch**: LMS POSTs to `/lti/launch`.
2.  **Redirect**: Server validates launch and redirects to `/app?ltik=JWT_TOKEN`.
3.  **Hydrate**: Client reads `ltik` from URL query params.
4.  **Data Fetching**: Client sends `Authorization: Bearer <ltik>` to `/api/me`.
    - _Note: This avoids "Third Party Cookie" issues known as the "Partitioning" problem in Safari/Chrome Incognito._

### Modifying the UI

Edit `ui-client/app/page.tsx` to change the main view.
The user context (Name, Email, Course ID, Roles) is automatically fetched in the `useEffect` hook.

### Modifying the LTI Logic

Edit `lti-server/src/index.js` to change how launches are handled or to add new API routes.

---

## 📁 Project Structure

```
.
├── lti-server/        # Node.js + Express + ltijs LTI 1.3 provider
│   └── src/index.js   # OIDC handshake, launch callback, /api/me, dynamic registration
├── ui-client/         # Next.js 14 (App Router) frontend
│   ├── app/page.tsx   # Landing page
│   ├── app/app/page.tsx  # Authenticated launch view (reads ltik, calls /api/me)
│   └── middleware.ts  # CSP / frame-ancestors so the tool renders in an LMS iframe
└── docker-compose.yml # Postgres + lti-server + ui-client
```

## 🤝 Contributing

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md). Please open
an issue before large changes, and keep the template small and easy to fork.

## 📄 License

[MIT](./LICENSE). Feel free to use this as a boilerplate for your commercial or open-source projects.
