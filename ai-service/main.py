import os
from datetime import datetime, timezone
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="GameCast AI Caption Service", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class TranscribeRequest(BaseModel):
    text: str
    speaker: str = "Speaker"
    language: str = "en"
    isFinal: bool = True


@app.get("/health")
def health():
    return {"status": "ok", "service": "gamecast-caption-ai"}


@app.post("/api/captions")
def generate_caption(payload: TranscribeRequest):
    if not payload.text.strip():
        return {"caption": None}
    return {
        "caption": {
            "speaker": payload.speaker,
            "text": payload.text.strip(),
            "language": payload.language,
            "isFinal": payload.isFinal,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
    }


@app.websocket("/ws/captions")
async def caption_stream(websocket: WebSocket):
    await websocket.accept()
    try:
        while True:
            message = await websocket.receive_text()
            await websocket.send_json({
                "speaker": "Speaker",
                "text": message.strip()[:500],
                "isFinal": True,
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "provider": "demo",
            })
    except WebSocketDisconnect:
        return
