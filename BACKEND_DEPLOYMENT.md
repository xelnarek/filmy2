# Kapi-Studio API backend (Google Cloud Run)

GitHub Pages serves the static editor only. It cannot execute `server.ts` or the Gemini routes. The Express backend in this repository is packaged in the supplied Node.js 24 Dockerfile and can run on Cloud Run.

## 1. Create a Gemini secret

Use Secret Manager; do not put the Gemini key in GitHub variables, the Docker image, or any `VITE_*` value.

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com identitytoolkit.googleapis.com
printf '%s' "$GEMINI_API_KEY" | gcloud secrets create kapi-studio-gemini-key --data-file=-
```

For key rotation, add a new secret version rather than changing the repository.

Grant the Cloud Run runtime service account access to this secret:

```bash
gcloud secrets add-iam-policy-binding kapi-studio-gemini-key \
  --member="serviceAccount:YOUR_CLOUD_RUN_SERVICE_ACCOUNT" \
  --role="roles/secretmanager.secretAccessor"
```

## 2. Deploy the backend

The default region below is Warsaw. Run this command from the repository root:

```bash
gcloud run deploy kapi-studio-api \
  --source . \
  --region europe-central2 \
  --allow-unauthenticated \
  --port 8080 \
  --memory 2Gi \
  --cpu 2 \
  --timeout 300 \
  --max-instances 3 \
  --concurrency 10 \
  --set-env-vars "NODE_ENV=production,REQUIRE_FIREBASE_AUTH=true,ALLOWED_ORIGINS=https://xelnarek.github.io" \
  --set-secrets "GEMINI_API_KEY=kapi-studio-gemini-key:latest"
```

The service is reachable publicly at the Cloud Run URL, but the three paid Gemini routes require a valid Firebase ID token. The frontend adds the token automatically when a user is signed in. The `/api/health` and `/api/capabilities` endpoints remain available for service diagnostics and feature discovery.

## 3. Configure Firebase token verification

The backend automatically reads the public `apiKey` from `firebase-applet-config.json`. You may override it with `FIREBASE_WEB_API_KEY` when the backend and frontend use different Firebase projects:

```bash
gcloud run services update kapi-studio-api \
  --region europe-central2 \
  --update-env-vars "FIREBASE_WEB_API_KEY=YOUR_FIREBASE_WEB_API_KEY,REQUIRE_FIREBASE_AUTH=true"
```

The backend verifies Firebase ID tokens with the Firebase Identity Toolkit account lookup endpoint and requires an active account with a verified email. In the app, sign in through the Google Drive/account control before using Gemini cloud features. Local development with `npm run dev` does not require this production authentication gate unless `REQUIRE_FIREBASE_AUTH=true` is set.

## 4. Connect GitHub Pages to Cloud Run

In GitHub, open **Settings → Secrets and variables → Actions → Variables** and create:

- `VITE_API_BASE_URL` — the Cloud Run service origin, for example `https://kapi-studio-api-xxxxx-ew.a.run.app`. Do not add `/api` to the end.
- `VITE_GOOGLE_CLIENT_ID` — retain the existing public OAuth client ID variable if Google sign-in/Drive is used.

The Pages workflow injects `VITE_API_BASE_URL` during the production build. Push to `main` or manually run the Pages workflow to publish the frontend against the backend. A blank variable intentionally keeps same-origin `/api` routing for local Express deployments.

The Cloud Run URL must be included in the Firebase Authentication authorized domains only when that host itself is used for Firebase sign-in. The Pages origin `xelnarek.github.io` must remain authorized for the public frontend. When developing the frontend locally against the remote backend, add `http://localhost:5173` to `ALLOWED_ORIGINS` as a second comma-separated origin.

## 5. Verify the service

```bash
curl -fsS https://YOUR_CLOUD_RUN_URL/api/health
curl -fsS https://YOUR_CLOUD_RUN_URL/api/capabilities
```

Expected health response: `{"ok":true}`. Capabilities report whether the Gemini key is present; paid operations additionally require a Firebase ID token.

## Operational safeguards

- Gemini keys are read only from the Cloud Run secret at runtime.
- Browser calls are restricted by the exact `ALLOWED_ORIGINS` list.
- TTS, transcription, and smart montage have separate per-IP request limits.
- JSON request sizes are capped per route; transcription chunks are limited to 240 seconds and 40 MiB of base64 audio.
- Cloud Run is capped at three instances in the example command.

CORS is not an authentication mechanism: command-line clients can call a public service. The Firebase token check protects paid routes, while per-instance rate limits and the Cloud Run instance cap reduce accidental or automated cost spikes. For a multi-user production service with higher traffic, move rate-limit counters to a shared store and configure a Google Cloud budget alert.
