# 🤟 ASL Learning Assistant

A production-ready web app for learning American Sign Language — AI-powered sign breakdowns, animated demonstrations, and live camera recognition.

[![FastAPI](https://img.shields.io/badge/FastAPI-0.115+-green)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-18.3+-blue)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9+-blue)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **Note:** This is a study tool that generates AI-powered text descriptions. Always verify signs with video tutorials and practice with fluent signers for accurate learning.

![Home page showing Sign of the Day, lesson plan, and streak card](docs/screenshots/Home_Page.png)

---

## What it does

Type any English phrase and get a complete ASL breakdown: grammar-reordered gloss, plain-English signing instructions, animated demonstrations, and links to video resources. Browse the full sign library at `/dictionary` — 100 verified signs with category filters, A–Z sidebar, and live animation previews. A built-in learning module with spaced repetition and live camera recognition round out the app. **Try it live: https://asl-app-673053352013.us-central1.run.app** (10 free translations a day per visitor; add your own Gemini key for more). You can also run it locally (see Quick Start) or host your own copy (see Hosting on Cloud Run).

---

## Key Features

**ASL Grammar Engine** — One Gemini call per phrase applies 11 documented ASL grammar rules (Time-Topic-Comment structure, topicalization, wh-question formation, negation, conditionals, verb directionality, classifiers, and number conventions). A gloss bar shows the English → ASL reordering visually on every result.

**Verified Knowledge Base** — 100 signs (A-Z, 0–9, 12 months, 52 common signs) are backed by descriptions sourced from Lifeprint/ASLU. Each sign card shows a **Verified** or **AI generated** badge so you always know the source. Exact matches are looked up directly; synonyms can be resolved via optional semantic similarity search.

**Deterministic Fingerspelling** — Proper nouns are detected through a 3-layer pipeline (gloss conventions in the prompt → the model marks fingerspelled words → Python post-processing), not LLM output. Multi-word proper nouns like "New York City" collapse into a single fingerspelled token with a letter-by-letter breakdown on the sign card.

**100 Animated Signs** — MediaPipe landmark-based stick figure animations for the full alphabet, numbers, months, and common vocabulary. A sticky SentenceAnimator plays all signs in sequence with word chip progress indicators; tap a sign card's preview to play that sign, and the card being played is highlighted. Every player shares one saved speed (0.5×, 0.75×, 1×) and a Mirror setting (as in a mirror, or as seen facing the signer), and the sentence player can loop. The **Sign Dictionary** (`/dictionary`) lets you browse all 100 signs by category — including derived filters for Greetings (8), Family (5), and Verified only (100) — with an A–Z sidebar and live animation previews on click; search understands same-meaning words (mom → mother, restroom → bathroom), word endings, typos and group names such as "months" or "feelings", shows related signs separately (dad → family), and a word that isn't in the library offers to translate it with AI instead.

**SM-2 Spaced Repetition** — The learning module schedules signs for review using the SM-2 algorithm (ease factor, interval, repetitions). Ten progressive levels unlock at 80% mastery, with three exercise types: pick the word for a sign, pick the sign for a word, and free recall. Sessions auto-save to localStorage so you can resume mid-session after navigating away — the level card shows "Resume session" when an incomplete session exists.

**Live Camera Recognition** — A TensorFlow.js classifier (36 classes: A–Z + 0–9; about 91% on people it never saw, leaving out look-alike handshapes such as 2/V) runs entirely in-browser via MediaPipe Hands (Tasks Vision API v0.10.32). Hold a sign for 1 second to add it to a spelled word, with Space, Backspace, Copy and Speak — no server round-trip. 2/V, 6/W, 9/F and 0/O are the same handshape in ASL, and J and Z need motion, so a single frame can't tell those apart.

**Sign Mode (experimental)** — The camera page's Signs switch recognizes whole signs from a 250-sign vocabulary, one or several in a row: MediaPipe pose, hand and face landmarks feed a 250-sign CTC model running in the browser with ONNX Runtime Web. Each sign is shown with the model's score and runners-up, and low scores are marked "Not sure". Two models can be compared from a Model control (the default `phrases05` and the newer `phrases07`). "Try signing" suggests six signs both models read reliably, and the full 250-sign vocabulary is searchable; timing and the evaluation tools sit in a collapsed "Diagnostics & evaluation" section. This is an early research model trained on stitched single-sign clips and is not yet validated on real signing; attempts can be saved as landmark-only JSON (never video) for evaluation.

**Production Infrastructure** — One Gemini call per translation with a fallback model, so the free tier serves about four times as many translations as before. Dual-layer caching (Redis + in-memory LRU) handles repeat translations. PWA with Service Worker: the app shell, sign data and, after one online visit to each camera mode, the recognition models work offline (translation always needs the network). Rate limiting, security headers, and privacy-preserving analytics with IP hashing.

---

## Screenshots

| Home | Translate | Learn | Camera |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/Home_Page.png" width="220" alt="Home page with Sign of the Day, lesson plan, and streak"> | <img src="docs/screenshots/Translation_Results.gif" width="220" alt="Translate results showing ASL gloss order, verified sign cards, and sentence animation"> | <img src="docs/screenshots/Learn_Page.gif" width="220" alt="Sign-to-word exercise with animated sign playing and multiple choice answers"> | <img src="docs/screenshots/Camera_Page.png" width="220" alt="Live camera recognizing the letter O with MediaPipe landmark overlay"> |

---

## Quick Start

### Prerequisites

- Node.js 22+, Python 3.11+
- [Google Gemini API key](https://aistudio.google.com/apikey) (free tier available)

### Local Development

```bash
# Install dependencies
npm install
pip install -r requirements.txt   # or: uv sync (also installs the test tools)

# Configure environment
cp .env.example .env
# Add GOOGLE_API_KEY to .env
```

Run both services simultaneously:

```bash
# Terminal 1 — Backend
python app.py          # http://localhost:8000

# Terminal 2 — Frontend
npm run dev            # http://localhost:5173
```

Open http://localhost:5173.

### Docker

```bash
docker-compose up
# or
docker build -t asl-guide . && docker run -p 8000:8000 -e GOOGLE_API_KEY=your_key asl-guide
```

### Hosting on Cloud Run (free tier)

The live app runs on Google Cloud Run with a free Neon Postgres database. Cloud Run scales to zero and has a monthly free allowance (2 million requests, 180,000 vCPU-seconds); Neon's free plan holds 0.5 GB and sleeps when idle. The app's data is small: feedback, 90 days of analytics, and the daily free-translation counter.

A database outside the container is required: Cloud Run starts fresh containers, so with SQLite the daily translation limit would reset every time.

**1. Database (Neon).** Create a project in the region nearest your Cloud Run region and copy the **direct** connection string (the host without `-pooler`). Paste it as given: the app converts Neon's `sslmode`/`channel_binding` parameters for its driver. Check it:

```bash
DATABASE_URL='postgresql://...' uv run python scripts/check_database.py
```

This creates the tables, runs every query the app makes, and removes its own test rows.

**2. Google Cloud, one time.** A project with billing enabled is needed even for the free tier; set a budget alert.

```bash
gcloud config set project PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com

printf '%s' 'GEMINI_KEY'         | gcloud secrets create google-api-key --data-file=-
printf '%s' 'NEON_URL'           | gcloud secrets create database-url   --data-file=-
printf '%s' 'ADMIN_PASSWORD'     | gcloud secrets create admin-password --data-file=-
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create ip-hash-salt  --data-file=-

# Let the service read them (Cloud Run runs as the default compute service account)
PROJECT_NUMBER=$(gcloud projects describe PROJECT_ID --format='value(projectNumber)')
gcloud projects add-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor

# A separate account for Cloud Build (source deploys), so the account the app runs as
# keeps only secret access. In newer organizations the default account gets no roles
# automatically, and without this the build fails with "storage.objects.get access"
gcloud iam service-accounts create cloud-build --display-name="Cloud Build for source deploys"
BUILD_SA=cloud-build@PROJECT_ID.iam.gserviceaccount.com
gcloud artifacts repositories create cloud-run-source-deploy --repository-format=docker --location=us-central1
gcloud artifacts repositories add-iam-policy-binding cloud-run-source-deploy --location=us-central1 \
  --member="serviceAccount:$BUILD_SA" --role=roles/artifactregistry.writer
gcloud projects add-iam-policy-binding PROJECT_ID --member="serviceAccount:$BUILD_SA" --role=roles/storage.objectViewer
gcloud projects add-iam-policy-binding PROJECT_ID --member="serviceAccount:$BUILD_SA" --role=roles/logging.logWriter
```

The source upload goes to a `run-sources-PROJECT_ID-us-central1` bucket that the first deploy creates; read access can be narrowed to that bucket afterwards (`gcloud storage buckets add-iam-policy-binding`). The script builds as `cloud-build@PROJECT_ID.iam.gserviceaccount.com` (`BUILD_SERVICE_ACCOUNT` to change it).

**3. Deploy** (also for every later update):

```bash
PROJECT_ID=PROJECT_ID scripts/deploy-cloudrun.sh
```

It builds the Dockerfile with Cloud Build and runs at most one container (the per-minute rate limit, admin lockout and translation cache are kept in memory).

**4. Check after the first deploy.**
- `https://<service-url>/health` responds.
- The logs (`gcloud run services logs read asl-app --region us-central1`) do **not** show `Ignoring X-Forwarded-For from untrusted peer`. If they do, every visitor shares one rate limit and one daily quota: add the address it names to `TRUSTED_PROXY_NETWORKS` in the script.
- Translate once on Wi-Fi and once on mobile data: `/api/rate-limit` should count each separately.
- Open `/camera` in Letters and in Signs mode with the browser console open: no Content Security Policy errors (production is the first place the CSP applies), and MediaPipe (jsdelivr, storage.googleapis.com) and the ONNX runtime (`/assets/ort-wasm-*.wasm`) load.
- After one translation and one feedback submission, `/admin` shows the feedback list and all the analytics panels (the Neon queries with date filters).
- Leave the app alone for more than 6 minutes, so Neon suspends, then load the page and translate: no errors, only a slower first request.

Each deploy stores an image in Artifact Registry (`cloud-run-source-deploy`), whose free storage is 0.5 GB. The deploy script sets a cleanup policy there that keeps the two newest images (the running one and one to roll back to) and deletes older ones.

#### Deploy from GitHub on every merge (optional)

`.github/workflows/deploy.yml` deploys each push to `main` once "Tests and Linting" has passed on it: it builds the image on GitHub's x86-64 runners, pushes it to Artifact Registry tagged with the commit, deploys it by digest with the same settings as `scripts/deploy-cloudrun.sh`, and checks `/health`. GitHub signs in through Workload Identity Federation, so no Google Cloud key is stored in GitHub. Until the variables below are set, the workflow skips itself. It can also be run by hand from the Actions tab. The live app is set up this way: merging a pull request deploys it.

One time, after steps 1–2 (`PROJECT_ID`, `PROJECT_NUMBER` as above; `REPO=shravnchandr/ASL-App`):

```bash
REGION=us-central1
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com

# The repository the workflow pushes to, kept to two images
gcloud artifacts repositories create asl-app --repository-format=docker --location=$REGION
PROJECT_ID=$PROJECT_ID REGION=$REGION scripts/set-registry-cleanup.sh asl-app

# A service account that may deploy, push images, and run the service as its runtime account
gcloud iam service-accounts create github-deploy --display-name="GitHub Actions deploy"
SA=github-deploy@$PROJECT_ID.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding $PROJECT_ID --member="serviceAccount:$SA" --role=roles/run.admin
gcloud artifacts repositories add-iam-policy-binding asl-app --location=$REGION \
  --member="serviceAccount:$SA" --role=roles/artifactregistry.writer
gcloud iam service-accounts add-iam-policy-binding ${PROJECT_NUMBER}-compute@developer.gserviceaccount.com \
  --member="serviceAccount:$SA" --role=roles/iam.serviceAccountUser

# Trust GitHub's tokens for this repository's main branch only
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub"
gcloud iam workload-identity-pools providers create-oidc asl-app --location=global \
  --workload-identity-pool=github --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository=='$REPO' && assertion.ref=='refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding $SA --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"

# Tell the workflow: repository variables, not secrets (none of these is a credential),
# and not environment variables: the job's `if:` reads GCP_PROJECT_ID before it enters
# the production environment, so a variable set only there would keep it skipped
gh variable set GCP_PROJECT_ID --body "$PROJECT_ID"
gh variable set GCP_REGION --body "$REGION"
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT --body "$SA"
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER \
  --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/asl-app"
```

The job runs in a GitHub environment called `production` (created on the first run). To approve each deploy by hand, add a required reviewer to it under Settings → Environments. Cost: GitHub Actions is free for public repositories; Cloud Run and Artifact Registry use is the same as deploying by hand.

---

#### Monitoring (free)

`.github/workflows/monitor.yml` runs every 30 minutes. It checks that the live app answers (`/health` and the home page), then reads Cloud Run's logs for errors since the previous check: unhandled exceptions, failed translations, and every 5xx answer, including "busy" 503s when Gemini's quota runs out. **A failed run is the alert:** GitHub emails it to whoever last changed the schedule. Make sure Settings → Notifications → Actions has email on, for failed workflows only. The run's summary lists the entries, with a link to Logs Explorer.

It's free because Cloud Monitoring's alert emails are billed per alert condition, while GitHub Actions is free on a public repository. Alerts can arrive up to about 30 minutes late (more when GitHub's scheduler is busy).

One-time setup, already done for the live app: a service account that can only read logs, which signs in through the same Workload Identity provider as deploys:

```bash
gcloud iam service-accounts create github-monitor --project "$PROJECT_ID"
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:github-monitor@${PROJECT_ID}.iam.gserviceaccount.com" --role=roles/logging.viewer
gcloud iam service-accounts add-iam-policy-binding "github-monitor@${PROJECT_ID}.iam.gserviceaccount.com" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/attribute.repository/OWNER/REPO"
gh variable set GCP_MONITOR_SERVICE_ACCOUNT --body "github-monitor@${PROJECT_ID}.iam.gserviceaccount.com"
```

`APP_URL` (optional) overrides the address it checks. GitHub turns off scheduled workflows after 60 days without repository activity; re-enable it in the Actions tab if that happens.

## Tech Stack

| Layer | Technologies |
|-------|-------------|
| Frontend | React 18.3, TypeScript 5.9, Vite 7, custom Calm design system |
| Backend | FastAPI, Python 3.11+, Google Gemini 3.1 Flash-Lite (3.5 Flash-Lite as fallback) |
| Browser ML | TensorFlow.js, MediaPipe Tasks Vision (hands, pose, face), ONNX Runtime Web |
| Database | SQLAlchemy async, SQLite (dev) / PostgreSQL (prod) |
| Caching | Redis (optional) + in-memory LRU fallback |
| Deployment | Docker, PWA (Service Worker + Web Manifest) |
| Testing | Vitest (262 frontend tests), pytest (200 backend tests) |

---

## Architecture

The backend makes **one Gemini call per phrase**: it reorders the English into ASL gloss order using 11 documented grammar rules and describes every sign, grounded by a verified knowledge base; the server then checks and verifies the answer. It uses Gemini 3.1 Flash-Lite and falls back to 3.5 Flash-Lite when the first is out of quota or busy (each has its own free quota). `scripts/eval_pipeline.py` checks a model or prompt change against 31 phrases. Results are cached at two layers (Redis + in-memory LRU), so a repeated phrase costs no Gemini request.

### Choosing the AI model (November 2026)

The app runs on Gemini's **free tier**, so the model had to be free, reliable under load, and accurate at ASL grammar. Older models are closed to new keys (`gemini-2.5-flash` and `2.5-flash-lite` answer "no longer available to new users"), so every candidate was tested with the real pipeline:

| Model | Result on the free tier |
|---|---|
| `gemini-3.5-flash`, `3.6-flash`, `3.7-flash` | Overloaded (503) or too slow (25 s per-call limit, 45–77 s per translation) |
| `gemini-3.8-flash` | Out of free quota (429) after a handful of requests |
| `gemini-flash-lite-latest` | Overloaded (503) |
| **`gemini-3.1-flash-lite`** | **31/31 phrases correct, about 2.4 s, on every run** |
| **`gemini-3.5-flash-lite`** | **31/31 phrases correct**, 1.6 s when quiet, 9 s under load |

3.1 Flash-Lite is the main model because it was the steadiest; 3.5 Flash-Lite is the fallback, used when 3.1 is out of quota or busy. Each model has its own free quota, so the fallback adds capacity too.

The same tests also changed the design. The pipeline used to make two calls per phrase (a grammar step, then a sign-description step). A single call was **as accurate** (31/31 against 30/30 answered), **2–3× faster** (2.4 s against 7.0 s) and uses **half the requests**. With about 500 free requests a day per model (third-party readings; AI Studio's Rate Limit page has the live numbers), that is roughly 1,000 translations a day instead of 250. Other providers' free tiers were compared too (OpenRouter, Groq, Cerebras, Mistral, Cloudflare Workers AI) and none offered more usable capacity for structured output.

**How a model is tested.** `scripts/eval_pipeline.py` runs the production pipeline on 31 phrases and checks each answer automatically:
- **Grammar:** wh-word last, negation last, time first, condition first, and a question's facial expression (furrowed or raised brows) on every sign.
- **Numbers:** quantities, ages and money as number signs, years in two parts, phone digits spelled.
- **Fingerspelling:** names, with a multi-word place as one token.
- **Verified signs:** they are used where the library has them.
- **Function words:** articles and "to be" are dropped.
- **Beginner descriptions:** plain English, with no handshape codes such as "B handshape".

Run it before changing the model, the fallback or the prompt (`GOOGLE_API_KEY=… uv run python scripts/eval_pipeline.py`). It needs a real key and about 31 of the day's requests, so it is not part of CI; the unit tests cover the pipeline's own logic with a fake model.

Full architecture, AI pipeline internals, and development guide: [CLAUDE.md](./CLAUDE.md)

Detailed docs:
- [Caching](docs/caching.md) — Translation caching, Redis setup
- [Admin Dashboard](docs/admin.md) — Analytics, feedback management, access
- [Production](docs/production.md) — Bundle sizes, optimizations, PostgreSQL, deployment notes
- [Troubleshooting](docs/troubleshooting.md) — Common issues and fixes

---

## Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch and open a Pull Request

---

## License

MIT — see [LICENSE](LICENSE)

---

## Acknowledgments

- **Bill Vicars / Lifeprint (ASLU)** — ASL education reference used for the verified sign knowledge base
- **Google Gemini** — AI-powered translation pipeline
- **Sign-model training data** — [PopSign ASL v1.0](https://signdata.cc.gatech.edu/view/datasets/popsign_v1_0/) (Starner et al., 2023, Georgia Tech and Deaf Professional Arts Network; [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), Google's [ASL Signs](https://www.kaggle.com/competitions/asl-signs/data) and [WLASL](https://dxli94.github.io/WLASL/) (Li et al., 2020). The data was processed into landmarks and the model is not endorsed by the dataset creators; full credits and changes are in [ATTRIBUTION.md](public/models/sign-phrases/ATTRIBUTION.md)
- **Custom Calm design system** — warm off-white, ocean accent, inspired by Apple Translate / Linear / Notion
- **FastAPI & React** — Core frameworks

---

*Built with ❤️ for the ASL community*
