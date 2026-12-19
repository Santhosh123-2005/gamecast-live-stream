# GameCast

GameCast is an AI-powered live streaming and video conferencing application for gaming and creator communities.

## Stack

- React + TypeScript + LiveKit Components
- Node.js + Express + LiveKit Server SDK
- Python + FastAPI
- Deepgram integration hooks
- PostgreSQL and Redis
- Docker and AWS-ready configuration
- OBS/RTMP support through LiveKit Ingress when LiveKit credentials are configured

## Local development

1. Install dependencies:

```powershell
npm install
npm install --prefix frontend
npm install --prefix backend
python -m pip install -r ai-service/requirements.txt
```

2. Copy `.env.example` to `.env` and set a valid `DEEPGRAM_API_KEY` to enable cloud captions. `DEEPGRAM_KEYTERMS` can optionally contain comma-separated game names or other domain terms. Deepgram usage may incur provider charges.
3. Start the local LiveKit media server in one terminal:

```powershell
docker compose up livekit
```

4. Start the app in another terminal:

```powershell
npm run dev
```

- Web: http://localhost:5173
- API: http://localhost:4000
- AI service: http://localhost:8000

The local LiveKit server lets multiple browsers on the same computer publish and view each other's camera and screen. Keep it running while testing rooms. The development API key and secret are for local testing only; configure a secured LiveKit server before deployment. If LiveKit is unavailable, the app keeps a local camera preview and clearly marks it as preview-only. For browsers on other devices, deploy the app and LiveKit on reachable HTTPS/WSS addresses and allow LiveKit's media ports through the host firewall.

Live captions use Deepgram's Nova-3 streaming model when `DEEPGRAM_API_KEY` is configured. The backend proxies microphone audio without exposing the API key to browsers, shows interim results, and enables multilingual auto-detection/code-switching for the model's 55 supported languages. Microphone audio is sent to Deepgram while the mic is on. The app supplies common gaming/product names as keyterms; add comma-separated domain terms with `DEEPGRAM_KEYTERMS` to improve recognition of names or jargon (this is vocabulary biasing, not model training). If Deepgram is not configured or unavailable, captions fall back to the browser's Web Speech engine and the selected language in Settings. No speech model is trained by this project, and neither provider can guarantee perfect spelling or support every language. The FastAPI caption endpoint remains a demo text formatter, not an audio transcription model.

The **Community** page lists public rooms and lets players join them or create a room. Authentication, chat, captions, transcript exports, browser-side stream recording, and caption/room preferences are also available locally. Recordings appear under **Recordings** and can be downloaded as WebM files; they are stored in the browser's IndexedDB on that device. Room hosts can copy an invite link or room ID from the room header; opening the invite link takes players directly to that room (after sign-in if needed). Players can also use **Join by ID** on the dashboard. The **People** control in a room shows connected participants and remains available on narrow/mobile screens.
