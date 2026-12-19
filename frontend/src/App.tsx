import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AudioLines,
  Captions,
  ChevronRight,
  CircleDot,
  Copy,
  Download,
  Film,
  LayoutDashboard,
  Link2,
  Mic,
  MonitorUp,
  Radio,
  Search,
  Settings,
  Square,
  Users,
  Video,
  X,
} from "lucide-react";
import {
  GridLayout,
  LayoutContextProvider,
  LiveKitRoom,
  ParticipantTile,
  RoomAudioRenderer,
  useLocalParticipant,
  useParticipants,
  useTracks,
} from "@livekit/components-react";
import "@livekit/components-styles";
import { Track } from "livekit-client";
import "./App.css";
import "./App.polish.css";

type User = { id: string; name: string; email: string };
type Room = { id: string; name: string; hostName: string; participants: number; status: string; visibility: string };
type RoomParticipant = { identity: string; name: string; isLocal: boolean };
type Caption = { id: string; speaker: string; text: string; isFinal: boolean; startMs?: number };
type ChatMessage = { id: string; user: string; text: string };
type SavedRecording = {
  id: string;
  roomId: string;
  roomName: string;
  createdAt: string;
  durationMs: number;
  blob: Blob;
};

function formatSubtitleTimestamp(milliseconds: number, separator: "." | ","): string {
  const totalMilliseconds = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1000);
  const remainder = totalMilliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${separator}${String(remainder).padStart(3, "0")}`;
}

function serializeCaptions(captions: Caption[], format: "txt" | "vtt" | "srt"): string {
  const finalCaptions = captions.filter((caption) => caption.isFinal && caption.text.trim());
  const timedCaptions = finalCaptions.map((caption, index) => ({
    ...caption,
    startMs: caption.startMs ?? index * 3000,
  }));
  if (format === "txt") {
    return timedCaptions
      .map((caption) => `[${formatSubtitleTimestamp(caption.startMs, ".")}] ${caption.speaker}: ${caption.text}`)
      .join("\n");
  }

  const cues = timedCaptions.map((caption, index) => {
    const nextStartMs = timedCaptions[index + 1]?.startMs ?? caption.startMs + 3000;
    const endMs = Math.max(caption.startMs + 1, Math.min(caption.startMs + 4000, nextStartMs));
    const separator = format === "srt" ? "," : ".";
    return `${index + 1}\n${formatSubtitleTimestamp(caption.startMs, separator)} --> ${formatSubtitleTimestamp(endMs, separator)}\n${caption.speaker}: ${caption.text.replace(/\s*\n\s*/g, " ")}`;
  });

  return format === "vtt" ? `WEBVTT\n\n${cues.join("\n\n")}\n` : `${cues.join("\n\n")}\n`;
}

const API = "http://localhost:4000/api";
const RECORDINGS_DB = "gamecast-recordings";

function openRecordingDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(RECORDINGS_DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("recordings", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open recording history."));
  });
}

async function saveRecording(recording: SavedRecording): Promise<void> {
  const database = await openRecordingDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("recordings", "readwrite");
    transaction.objectStore("recordings").put(recording);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Could not save this recording."));
    transaction.onabort = () => reject(transaction.error || new Error("Saving the recording was cancelled."));
  }).finally(() => database.close());
}

async function loadRecordings(): Promise<SavedRecording[]> {
  const database = await openRecordingDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("recordings", "readonly").objectStore("recordings").getAll();
    request.onsuccess = () => {
      database.close();
      resolve((request.result as SavedRecording[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    };
    request.onerror = () => {
      database.close();
      reject(request.error || new Error("Could not load recording history."));
    };
  });
}

function App() {
  const [token, setToken] = useState(localStorage.getItem("gamecast_token") || "");
  const [user, setUser] = useState<User | null>(() => {
    const saved = localStorage.getItem("gamecast_user");
    return saved ? JSON.parse(saved) : null;
  });
  const [authMessage, setAuthMessage] = useState("");
  const [screen, setScreen] = useState<"dashboard" | "room" | "transcripts" | "recordings" | "settings" | "community">("dashboard");
  const [rooms, setRooms] = useState<Room[]>([]);
  const [communityError, setCommunityError] = useState("");
  const [activeRoom, setActiveRoom] = useState<Room | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [createRoomError, setCreateRoomError] = useState("");
  const [joinRoomId, setJoinRoomId] = useState("");
  const [joinError, setJoinError] = useState("");
  const [copiedRoomId, setCopiedRoomId] = useState(false);
  const [copiedRoomLink, setCopiedRoomLink] = useState(false);
  const [inviteRoomId, setInviteRoomId] = useState(
    () => new URLSearchParams(window.location.search).get("room")?.trim() || "",
  );
  const [roomVisibility, setRoomVisibility] = useState(localStorage.getItem("gamecast_room_visibility") || "public");
  const [captionEnabled, setCaptionEnabled] = useState(() => localStorage.getItem("gamecast_captions_enabled") !== "false");
  const [captionLanguage, setCaptionLanguage] = useState(localStorage.getItem("gamecast_caption_language") || "en-US");
  const [captionSize, setCaptionSize] = useState(localStorage.getItem("gamecast_caption_size") || "medium");
  const [captionPosition, setCaptionPosition] = useState(localStorage.getItem("gamecast_caption_position") || "bottom");
  const [captions, setCaptions] = useState<Caption[]>([
    { id: "1", speaker: "Nova", text: "Welcome to the arena. Are you ready?", isFinal: true, startMs: 0 },
    { id: "2", speaker: "Kira", text: "Ready! Let’s take the first objective.", isFinal: true, startMs: 3000 },
  ]);
  const [chat, setChat] = useState<ChatMessage[]>([
    { id: "1", user: "Nova", text: "GGs on that last round!" },
    { id: "2", user: "Rex", text: "That comeback was insane" },
  ]);
  const [chatText, setChatText] = useState("");
  const [livekit, setLivekit] = useState<{ url: string; token: string; demo: boolean } | null>(null);
  const [livekitConnected, setLivekitConnected] = useState(false);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [roomPanel, setRoomPanel] = useState<"chat" | "people">("chat");
  const [roomPanelOpen, setRoomPanelOpen] = useState(false);
  const [recordingAudioTracks, setRecordingAudioTracks] = useState<MediaStreamTrack[]>([]);
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingError, setRecordingError] = useState("");
  const [recordingMessage, setRecordingMessage] = useState("");
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [screenEnabled, setScreenEnabled] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [livekitError, setLivekitError] = useState("");
  const cameraRef = useRef<HTMLVideoElement>(null);
  const screenRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const microphoneStreamRef = useRef<MediaStream | null>(null);
  const microphoneEnabledRef = useRef(false);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<any>(null);
  const deepgramSocketRef = useRef<WebSocket | null>(null);
  const captionRecorderRef = useRef<MediaRecorder | null>(null);
  const captionSessionRef = useRef(0);
  const captionTimelineRef = useRef(6000);
  const captionSessionStartRef = useRef<number | null>(null);
  const stageRef = useRef<HTMLElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingCanvasStreamRef = useRef<MediaStream | null>(null);
  const recordingAudioContextRef = useRef<AudioContext | null>(null);
  const recordingAnimationRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef<number>(0);

  const authHeaders = useMemo(() => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` }), [token]);

  const joinRoom = useCallback(async (room: Room) => {
    setActiveRoom(room);
    setParticipants(user ? [{ identity: user.id, name: user.name, isLocal: true }] : []);
    setRoomPanel("chat");
    setRoomPanelOpen(false);
    setScreen("room");
    setLivekit(null);
    setLivekitConnected(false);
    setLivekitError("");
    try {
      const response = await fetch(`${API}/rooms/${room.id}/token`, { method: "POST", headers: authHeaders });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not connect to the media service.");
      setLivekit({ url: data.livekitUrl, token: data.token, demo: Boolean(data.demo) });
    } catch (error) {
      setLivekit({ url: "", token: "", demo: true });
      setLivekitError(error instanceof Error ? error.message : "Could not connect to the media service.");
    }
  }, [authHeaders, user]);

  useEffect(() => {
    if (!token) return;
    fetch(`${API}/rooms`, { headers: authHeaders })
      .then((response) => {
        if (response.status === 401) {
          resetSession("Your previous session expired after the server restarted. Create your account again to continue.");
          return [];
        }
        return response.ok ? response.json() : [];
      })
      .then(setRooms)
      .catch(() => setRooms([]));
  }, [token, authHeaders]);

  useEffect(() => {
    if (screen !== "community" || !token) return;
    fetch(`${API}/rooms`, { headers: authHeaders })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load public rooms.");
        return response.json();
      })
      .then((loadedRooms: Room[]) => {
        setRooms(loadedRooms);
        setCommunityError("");
      })
      .catch((error: unknown) => setCommunityError(error instanceof Error ? error.message : "Could not load public rooms."));
  }, [screen, token, authHeaders]);

  useEffect(() => {
    if (!token || !inviteRoomId) return;
    let cancelled = false;
    const joinFromInvite = async () => {
      try {
        const response = await fetch(`${API}/rooms/${encodeURIComponent(inviteRoomId)}`, { headers: authHeaders });
        const room = await response.json();
        if (!response.ok) {
          if (!cancelled) {
            setJoinRoomId(inviteRoomId);
            setJoinError(room.error || "This room link is invalid or the room has ended.");
            setShowJoin(true);
          }
          return;
        }
        if (cancelled) return;
        await joinRoom(room);
        const url = new URL(window.location.href);
        url.searchParams.delete("room");
        window.history.replaceState({}, "", url);
        setInviteRoomId("");
      } catch {
        if (!cancelled) {
          setJoinRoomId(inviteRoomId);
          setJoinError("Unable to reach the server. Check that the backend is running.");
          setShowJoin(true);
        }
      }
    };
    void joinFromInvite();
    return () => { cancelled = true; };
  }, [token, inviteRoomId, authHeaders, joinRoom]);

  useEffect(() => {
    if (screen !== "recordings") return;
    loadRecordings()
      .then(setRecordings)
      .catch((error: unknown) => setRecordingError(error instanceof Error ? error.message : "Could not load recording history."));
  }, [screen]);

  useEffect(() => {
    return () => {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      stopCaptionSession();
    };
  }, []);

  useEffect(() => {
    if (!cameraEnabled || !cameraRef.current || !cameraStreamRef.current) return;
    cameraRef.current.srcObject = cameraStreamRef.current;
    cameraRef.current.play().catch((error: unknown) => {
      setMediaError(error instanceof Error ? error.message : "Could not display the camera preview.");
    });
  }, [cameraEnabled]);

  useEffect(() => {
    if (!screenEnabled || !screenRef.current || !screenStreamRef.current) return;
    screenRef.current.srcObject = screenStreamRef.current;
    screenRef.current.play().catch((error: unknown) => {
      setMediaError(error instanceof Error ? error.message : "Could not display the screen share.");
    });
  }, [screenEnabled]);

  async function startCamera() {
    if (cameraEnabled) {
      cameraStreamRef.current?.getVideoTracks().forEach((track) => {
        track.enabled = false;
      });
      setCameraEnabled(false);
      return;
    }

    try {
      setMediaError("");
      const stream = cameraStreamRef.current || await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      cameraStreamRef.current = stream;
      stream.getVideoTracks().forEach((track) => { track.enabled = true; });
      setCameraEnabled(true);
    } catch (error: any) {
      setMediaError(error?.message || "Camera permission is required.");
    }
  }

  async function toggleMicrophone() {
    if (microphoneEnabled) {
      microphoneStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = false; });
      stopCaptionSession();
      setMicrophoneEnabled(false);
      return;
    }

    try {
      setMediaError("");
      const stream = microphoneStreamRef.current || await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
      microphoneStreamRef.current = stream;
      stream.getAudioTracks().forEach((track) => { track.enabled = true; });
      microphoneEnabledRef.current = true;
      setMicrophoneEnabled(true);
      void startDeepgramCaptions(stream);
    } catch (error: any) {
      setMediaError(error?.message || "Microphone permission is required.");
    }
  }

  function startBrowserCaptions() {
    if (recognitionRef.current) return;
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setMediaError("Live browser captions are not supported in this browser. Use Chrome or Edge.");
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = captionLanguage;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event: any) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const text = event.results[index][0].transcript;
        if (text.trim()) publishCaptionText(text, event.results[index].isFinal);
      }
    };
    recognition.onerror = (event: any) => {
      if (event.error !== "aborted" && event.error !== "no-speech") {
        setMediaError(`Speech recognition issue: ${event.error}. It will retry while your microphone is on.`);
      }
    };
    recognition.onend = () => {
      if (!microphoneEnabledRef.current) return;
      window.setTimeout(() => {
        if (!microphoneEnabledRef.current || recognitionRef.current !== recognition) return;
        try {
          recognition.start();
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "InvalidStateError")) {
            setMediaError(error instanceof Error ? error.message : "Could not restart speech recognition.");
          }
        }
      }, 150);
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (error) {
      recognitionRef.current = null;
      microphoneEnabledRef.current = false;
      setMicrophoneEnabled(false);
      setMediaError(error instanceof Error ? error.message : "Could not start speech recognition.");
    }
  }

  function publishCaptionText(text: string, isFinal: boolean) {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (captionSessionStartRef.current === null) {
      captionSessionStartRef.current = Date.now() - captionTimelineRef.current;
    }
    const startMs = Math.max(captionTimelineRef.current, Date.now() - captionSessionStartRef.current);
    if (isFinal) captionTimelineRef.current = startMs + 1;
    setCaptions((current) => {
      const withoutInterim = current.filter((caption) => caption.id !== "interim-caption");
      return isFinal
        ? [...withoutInterim, { id: crypto.randomUUID(), speaker: user?.name || "You", text: trimmed, isFinal: true, startMs }]
        : [...withoutInterim, { id: "interim-caption", speaker: user?.name || "You", text: trimmed, isFinal: false, startMs }];
    });
  }

  async function startDeepgramCaptions(stream: MediaStream) {
    if (deepgramSocketRef.current || captionRecorderRef.current || recognitionRef.current) return;
    if (captionSessionStartRef.current === null) {
      captionSessionStartRef.current = Date.now() - captionTimelineRef.current;
    }
    const sessionId = ++captionSessionRef.current;
    try {
      const response = await fetch(`${API}/captions/session`, { method: "POST", headers: authHeaders });
      const data = await response.json();
      if (!response.ok || typeof data.token !== "string") {
        throw new Error(data.error || "Could not start Deepgram captions.");
      }
      if (sessionId !== captionSessionRef.current || !microphoneEnabledRef.current) return;

      const socketUrl = `${API.replace(/^http/, "ws")}/captions/stream?token=${encodeURIComponent(data.token)}`;
      const socket = new WebSocket(socketUrl);
      deepgramSocketRef.current = socket;
      socket.onmessage = (event) => {
        if (sessionId !== captionSessionRef.current) return;
        let message: {
          type?: string;
          message?: string;
          is_final?: boolean;
          channel?: { alternatives?: Array<{ transcript?: string }> };
        };
        try {
          message = JSON.parse(String(event.data));
        } catch {
          fallbackToBrowserCaptions(sessionId, "Deepgram returned an unreadable response.");
          return;
        }
        if (message.type === "ready") {
          if (typeof MediaRecorder === "undefined") {
            fallbackToBrowserCaptions(sessionId, "This browser cannot stream microphone audio to Deepgram.");
            return;
          }
          const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]
            .find((type) => MediaRecorder.isTypeSupported(type));
          try {
            const recorder = mimeType
              ? new MediaRecorder(stream, { mimeType })
              : new MediaRecorder(stream);
            recorder.ondataavailable = (audioEvent) => {
              if (audioEvent.data.size && deepgramSocketRef.current === socket && socket.readyState === WebSocket.OPEN) {
                socket.send(audioEvent.data);
              }
            };
            recorder.onerror = () => fallbackToBrowserCaptions(sessionId, "Deepgram audio capture failed.");
            captionRecorderRef.current = recorder;
            recorder.start(250);
            setMediaError("");
          } catch (error) {
            fallbackToBrowserCaptions(
              sessionId,
              error instanceof Error ? error.message : "Could not capture audio for Deepgram.",
            );
          }
          return;
        }
        if (message.type === "error") {
          fallbackToBrowserCaptions(sessionId, message.message || "Deepgram captions are unavailable.");
          return;
        }
        const transcript = message.channel?.alternatives?.[0]?.transcript;
        if (message.type === "Results" && transcript) {
          publishCaptionText(transcript, Boolean(message.is_final));
        }
      };
      socket.onerror = () => fallbackToBrowserCaptions(sessionId, "Could not connect to Deepgram.");
      socket.onclose = () => {
        if (sessionId === captionSessionRef.current && microphoneEnabledRef.current) {
          fallbackToBrowserCaptions(sessionId, "Deepgram disconnected.");
        }
      };
    } catch (error) {
      if (sessionId !== captionSessionRef.current || !microphoneEnabledRef.current) return;
      fallbackToBrowserCaptions(
        sessionId,
        error instanceof Error ? error.message : "Deepgram is unavailable.",
      );
    }
  }

  function fallbackToBrowserCaptions(sessionId: number, reason: string) {
    if (sessionId !== captionSessionRef.current || !microphoneEnabledRef.current) return;
    captionSessionRef.current += 1;
    const recorder = captionRecorderRef.current;
    captionRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    const socket = deepgramSocketRef.current;
    deepgramSocketRef.current = null;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    setMediaError(`${reason} Falling back to browser captions.`);
    startBrowserCaptions();
  }

  function stopCaptionSession() {
    microphoneEnabledRef.current = false;
    captionSessionStartRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.stop();
    const recorder = captionRecorderRef.current;
    captionRecorderRef.current = null;
    const socket = deepgramSocketRef.current;
    const finishDeepgramStream = () => {
      if (!socket) return;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "CloseStream" }));
        const closeTimeout = window.setTimeout(() => {
          if (socket.readyState < WebSocket.CLOSING) socket.close();
          if (captionSessionRef.current === sessionId) captionSessionRef.current += 1;
        }, 1500);
        socket.addEventListener("close", () => {
          window.clearTimeout(closeTimeout);
          if (captionSessionRef.current === sessionId) captionSessionRef.current += 1;
        }, { once: true });
      } else {
        if (socket.readyState < WebSocket.CLOSING) socket.close();
        if (captionSessionRef.current === sessionId) captionSessionRef.current += 1;
      }
      if (deepgramSocketRef.current === socket) deepgramSocketRef.current = null;
    };
    const sessionId = captionSessionRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.addEventListener("stop", finishDeepgramStream, { once: true });
      recorder.stop();
    } else finishDeepgramStream();
  }

  function handleLiveKitMicrophoneChange(enabled: boolean, track: MediaStreamTrack | null) {
    microphoneEnabledRef.current = enabled;
    setMicrophoneEnabled(enabled);
    if (enabled && track) void startDeepgramCaptions(new MediaStream([track]));
    else if (enabled) setMediaError("Waiting for the microphone audio track.");
    else if (!enabled) stopCaptionSession();
  }

  async function toggleScreenShare() {
    if (screenEnabled) {
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = null;
      setScreenEnabled(false);
      return;
    }
    try {
      setMediaError("");
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenStreamRef.current = stream;
      setScreenEnabled(true);
      stream.getVideoTracks()[0]?.addEventListener("ended", () => setScreenEnabled(false));
    } catch (error: any) {
      setMediaError(error?.message || "Screen sharing was cancelled.");
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const isRegister = form.get("mode") === "register";
    const body = isRegister
      ? { name: form.get("name"), email: form.get("email"), password: form.get("password") }
      : { email: form.get("email"), password: form.get("password") };
    const endpoint = isRegister ? "register" : "login";
    const response = await fetch(`${API}/auth/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) {
      alert(data.error?.message || data.error || "Unable to sign in");
      return;
    }
    localStorage.setItem("gamecast_token", data.token);
    localStorage.setItem("gamecast_user", JSON.stringify(data.user));
    setAuthMessage("");
    setToken(data.token);
    setUser(data.user);
  }

  function resetSession(message: string) {
    stopRecording();
    stopCaptionSession();
    microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
    microphoneStreamRef.current = null;
    setMicrophoneEnabled(false);
    localStorage.removeItem("gamecast_token");
    localStorage.removeItem("gamecast_user");
    setAuthMessage(message);
    setToken("");
    setUser(null);
  }

  function logout() {
    resetSession("");
  }

  async function createRoom(event: FormEvent) {
    event.preventDefault();
    setCreateRoomError("");
    try {
      const response = await fetch(`${API}/rooms`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: roomName, visibility: roomVisibility }),
      });
      if (response.status === 401) {
        resetSession("Your previous session expired after the server restarted. Create your account again to continue.");
        return;
      }
      if (!response.ok) {
        const data = await response.json();
        setCreateRoomError(typeof data.error === "string" ? data.error : "Could not create the room.");
        return;
      }
      const room = await response.json();
      setRooms((current) => [room, ...current]);
      setShowCreate(false);
      setRoomName("");
      await joinRoom(room);
    } catch (error) {
      setCreateRoomError(error instanceof Error ? error.message : "Could not create the room.");
    }
  }

  async function joinRoomById(event: FormEvent) {
    event.preventDefault();
    const id = joinRoomId.trim();
    if (!id) return;
    setJoinError("");
    try {
      const response = await fetch(`${API}/rooms/${encodeURIComponent(id)}`, { headers: authHeaders });
      const room = await response.json();
      if (!response.ok) {
        setJoinError(room.error || "Could not find that room.");
        return;
      }
      setShowJoin(false);
      setJoinRoomId("");
      await joinRoom(room);
    } catch {
      setJoinError("Unable to reach the server. Check that the backend is running.");
    }
  }

  async function copyRoomId() {
    if (!activeRoom) return;
    try {
      await navigator.clipboard.writeText(activeRoom.id);
      setCopiedRoomId(true);
      window.setTimeout(() => setCopiedRoomId(false), 1800);
    } catch {
      window.prompt("Copy this room ID:", activeRoom.id);
    }
  }

  async function copyRoomLink() {
    if (!activeRoom) return;
    const url = new URL(window.location.href);
    url.searchParams.set("room", activeRoom.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedRoomLink(true);
      window.setTimeout(() => setCopiedRoomLink(false), 1800);
    } catch {
      window.prompt("Copy this room invite link:", url.toString());
    }
  }

  function submitChat(event: FormEvent) {
    event.preventDefault();
    if (!chatText.trim()) return;
    setChat((current) => [...current, { id: crypto.randomUUID(), user: user?.name || "You", text: chatText.trim() }]);
    if (activeRoom) {
      fetch(`${API}/rooms/${activeRoom.id}/chat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ message: chatText.trim() }),
      }).catch(() => undefined);
    }
    setChatText("");
  }

  function downloadTranscript(format: "txt" | "vtt" | "srt", source: Caption[] = captions) {
    const content = serializeCaptions(source, format);
    const mimeType = format === "vtt" ? "text/vtt;charset=utf-8" : format === "srt" ? "application/x-subrip;charset=utf-8" : "text/plain;charset=utf-8";
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const anchor = document.createElement("a");
    const baseName = (activeRoom?.name || "gamecast").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "gamecast";
    anchor.href = url;
    anchor.download = `${baseName}-${format}.${format}`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function startRecording() {
    const stage = stageRef.current;
    if (!activeRoom || !stage) return;
    if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function") {
      setRecordingError("This browser does not support recording. Use Chrome or Edge.");
      return;
    }
    if (!Array.from(stage.querySelectorAll("video")).some((video) => video.videoWidth > 0)) {
      setRecordingError("Turn on your camera or start screen sharing before recording.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d");
    if (!context) {
      setRecordingError("Could not prepare the video recorder.");
      return;
    }

    const drawFrame = () => {
      context.fillStyle = "#111114";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const videos = Array.from(stage.querySelectorAll("video")).filter(
        (video) => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0,
      );
      if (videos.length) {
        const columns = videos.length === 1 ? 1 : 2;
        const rows = Math.ceil(videos.length / columns);
        const tileWidth = canvas.width / columns;
        const tileHeight = canvas.height / rows;
        videos.forEach((video, index) => {
          const x = (index % columns) * tileWidth;
          const y = Math.floor(index / columns) * tileHeight;
          const sourceRatio = video.videoWidth / video.videoHeight;
          const tileRatio = tileWidth / tileHeight;
          let sx = 0;
          let sy = 0;
          let sw = video.videoWidth;
          let sh = video.videoHeight;
          if (sourceRatio > tileRatio) {
            sw = video.videoHeight * tileRatio;
            sx = (video.videoWidth - sw) / 2;
          } else {
            sh = video.videoWidth / tileRatio;
            sy = (video.videoHeight - sh) / 2;
          }
          context.drawImage(video, sx, sy, sw, sh, x, y, tileWidth, tileHeight);
        });
      }

      const captionLines = Array.from(stage.querySelectorAll(".captions-overlay p"))
        .map((line) => line.textContent?.trim())
        .filter((line): line is string => Boolean(line))
        .slice(-2);
      captionLines.forEach((line, index) => {
        const y = canvas.height - 70 + index * 30;
        context.font = "600 20px sans-serif";
        const width = Math.min(context.measureText(line).width + 32, canvas.width - 80);
        context.fillStyle = "rgba(12, 12, 16, 0.8)";
        context.fillRect((canvas.width - width) / 2, y - 23, width, 29);
        context.fillStyle = "#ffffff";
        context.textAlign = "center";
        context.fillText(line, canvas.width / 2, y, canvas.width - 100);
      });
      recordingAnimationRef.current = requestAnimationFrame(drawFrame);
    };

    setRecordingError("");
    setRecordingMessage("");
    drawFrame();
    const canvasStream = canvas.captureStream(30);
    recordingCanvasStreamRef.current = canvasStream;
    const audioTracks = (livekit && !livekit.demo
      ? recordingAudioTracks
      : microphoneStreamRef.current?.getAudioTracks() || []
    ).filter((track) => track.readyState === "live" && track.enabled);
    let audioDestination: MediaStreamAudioDestinationNode | null = null;
    try {
      if (audioTracks.length) {
        const audioContext = new AudioContext();
        recordingAudioContextRef.current = audioContext;
        const destination = audioContext.createMediaStreamDestination();
        audioDestination = destination;
        audioTracks.forEach((track) => {
          const source = audioContext.createMediaStreamSource(new MediaStream([track]));
          source.connect(destination);
        });
        await audioContext.resume();
      }

      const recorderStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...(audioDestination?.stream.getAudioTracks() || []),
      ]);
      const mimeType = [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = mimeType ? new MediaRecorder(recorderStream, { mimeType }) : new MediaRecorder(recorderStream);
      const chunks: BlobPart[] = [];
      recordingStartedAtRef.current = Date.now();
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => setRecordingError("Recording stopped because the browser reported a media error.");
      recorder.onstop = async () => {
        if (recordingAnimationRef.current !== null) cancelAnimationFrame(recordingAnimationRef.current);
        recordingAnimationRef.current = null;
        recordingCanvasStreamRef.current?.getTracks().forEach((track) => track.stop());
        recordingCanvasStreamRef.current = null;
        await recordingAudioContextRef.current?.close();
        recordingAudioContextRef.current = null;
        recorderRef.current = null;
        setIsRecording(false);

        const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
        if (!blob.size) {
          setRecordingError("The recording was empty. Make sure a camera or screen share is visible before recording.");
          return;
        }
        const saved: SavedRecording = {
          id: crypto.randomUUID(),
          roomId: activeRoom.id,
          roomName: activeRoom.name,
          createdAt: new Date(recordingStartedAtRef.current).toISOString(),
          durationMs: Date.now() - recordingStartedAtRef.current,
          blob,
        };
        try {
          await saveRecording(saved);
          setRecordings((current) => [saved, ...current]);
          setRecordingMessage("Recording saved to your history.");
        } catch (error) {
          setRecordingError(error instanceof Error ? error.message : "Could not save this recording in browser storage.");
        }
      };
      recorder.start(1000);
      setIsRecording(true);
    } catch (error) {
      if (recordingAnimationRef.current !== null) cancelAnimationFrame(recordingAnimationRef.current);
      recordingAnimationRef.current = null;
      canvasStream.getTracks().forEach((track) => track.stop());
      recordingCanvasStreamRef.current = null;
      await recordingAudioContextRef.current?.close();
      recordingAudioContextRef.current = null;
      setRecordingError(error instanceof Error ? error.message : "Could not start recording.");
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  function downloadRecording(recording: SavedRecording) {
    const url = URL.createObjectURL(recording.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${recording.roomName.replace(/[^a-z0-9-_]+/gi, "-")}-${recording.createdAt.slice(0, 10)}.webm`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function navigateTo(next: "dashboard" | "room" | "transcripts" | "recordings" | "settings" | "community") {
    if (next !== "room") {
      stopRecording();
      stopCaptionSession();
      microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
      microphoneStreamRef.current = null;
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
      screenStreamRef.current?.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = null;
      setMicrophoneEnabled(false);
      setCameraEnabled(false);
      setScreenEnabled(false);
    }
    setScreen(next);
  }

  function updateCaptionEnabled(enabled: boolean) {
    localStorage.setItem("gamecast_captions_enabled", String(enabled));
    setCaptionEnabled(enabled);
  }

  function updateCaptionLanguage(language: string) {
    localStorage.setItem("gamecast_caption_language", language);
    setCaptionLanguage(language);
  }

  function updateCaptionSize(size: string) {
    localStorage.setItem("gamecast_caption_size", size);
    setCaptionSize(size);
  }

  function updateCaptionPosition(position: string) {
    localStorage.setItem("gamecast_caption_position", position);
    setCaptionPosition(position);
  }

  function updateRoomVisibility(visibility: string) {
    localStorage.setItem("gamecast_room_visibility", visibility);
    setRoomVisibility(visibility);
  }

  function formatDuration(durationMs: number) {
    const totalSeconds = Math.floor(durationMs / 1000);
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
  }

  function generateDemoCaption() {
    const lines = [
      "The final objective is now live.",
      "That move completely changed the match.",
      "Stay close and watch the minimap.",
      "Perfect timing—great team play.",
    ];
    const startMs = captionTimelineRef.current;
    captionTimelineRef.current += 3000;
    setCaptions((current) => [
      ...current,
      { id: crypto.randomUUID(), speaker: user?.name || "You", text: lines[Math.floor(Math.random() * lines.length)], isFinal: true, startMs },
    ]);
  }

  if (!token || !user) return <LoginScreen onSubmit={login} message={authMessage} initialMode={authMessage ? "register" : "login"} />;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => navigateTo("dashboard")} aria-label="GameCast home">
          <span className="brand-mark"><Radio size={19} /></span>
          <span>GAMECAST</span>
        </button>
        <nav>
          <button className={screen === "dashboard" ? "active" : ""} onClick={() => navigateTo("dashboard")}><LayoutDashboard size={18} /><span>Discover</span></button>
          <button className={screen === "room" ? "active" : ""} onClick={() => activeRoom ? navigateTo("room") : setShowCreate(true)}><Video size={18} /><span>Live Rooms</span></button>
          <button className={screen === "transcripts" ? "active" : ""} onClick={() => navigateTo("transcripts")}><Captions size={18} /><span>Transcripts</span></button>
          <button className={screen === "recordings" ? "active" : ""} onClick={() => navigateTo("recordings")}><Film size={18} /><span>Recordings</span></button>
          <button className={screen === "community" ? "active" : ""} onClick={() => navigateTo("community")}><Users size={18} /><span>Community</span></button>
          <button className={screen === "settings" ? "active" : ""} onClick={() => navigateTo("settings")}><Settings size={18} /><span>Settings</span></button>
        </nav>
        <div className="sidebar-footer">
          <button className={screen === "settings" ? "active" : ""} onClick={() => navigateTo("settings")}><Settings size={18} /><span>Settings</span></button>
          <div className="profile">
            <div className="avatar">{user.name.slice(0, 1).toUpperCase()}</div>
            <div><strong>{user.name}</strong><small>Creator</small></div>
            <button className="icon-button" onClick={logout} title="Sign out"><X size={15} /></button>
          </div>
        </div>
      </aside>

      {screen === "dashboard" && (
        <main className="main">
          <header className="topbar">
            <div className="search"><Search size={17} /><input placeholder="Search streams, creators, games" /></div>
            <button className="join-button" onClick={() => { setJoinError(""); setShowJoin(true); }}>Join by ID</button>
            <button className="create-button" onClick={() => setShowCreate(true)}>Create Room <ChevronRight size={16} /></button>
          </header>
          <section className="content">
            <div className="hero">
              <div className="hero-copy">
                <span className="eyebrow">LIVE NOW</span>
                <h1>Play together.<br />Talk naturally.</h1>
                <p>Meet, stream, and share every moment with real-time AI captions.</p>
                <button onClick={() => setShowCreate(true)}><Radio size={17} /> Start streaming</button>
              </div>
              <div className="hero-orb"><div className="orb-ring"><Radio size={38} /></div></div>
            </div>
            <div className="section-heading"><div><span>FEATURED LIVE</span><h2>Trending rooms</h2></div><button>View all</button></div>
            <div className="room-grid">
              {(rooms.length ? rooms : [
                { id: "demo-1", name: "Ranked grind & chill", hostName: "Nova", participants: 128, status: "live", visibility: "public" },
                { id: "demo-2", name: "Community game night", hostName: "Kira", participants: 84, status: "live", visibility: "public" },
                { id: "demo-3", name: "Speedrun practice", hostName: "Rex", participants: 43, status: "live", visibility: "public" },
              ] as Room[]).map((room, index) => (
                <article className="room-card" key={room.id} onClick={() => joinRoom(room)}>
                  <div className={`room-preview preview-${index + 1}`}>
                    <div className="live-pill"><span /> LIVE</div>
                    <div className="viewer-count"><Users size={13} /> {room.participants}</div>
                    <button className="card-play"><Video size={18} /></button>
                  </div>
                  <div className="room-meta">
                    <div className="avatar small">{room.hostName.slice(0, 1)}</div>
                    <div><h3>{room.name}</h3><p>{room.hostName} · Gaming</p></div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </main>
      )}

      {screen === "recordings" && (
        <main className="main recordings-page">
          <header className="topbar"><h2>Recording history</h2></header>
          <section className="content">
            <p className="recordings-notice">Recordings are saved in this browser on this device. Download a file to keep a copy elsewhere.</p>
            {recordingError && <p className="recordings-error" role="status">{recordingError}</p>}
            {recordingMessage && <p className="recordings-success" role="status">{recordingMessage}</p>}
            {recordings.length ? (
              <div className="recordings-list">
                {recordings.map((recording) => (
                  <article className="recording-row" key={recording.id}>
                    <div className="recording-icon"><Film size={21} /></div>
                    <div className="recording-info">
                      <strong>{recording.roomName}</strong>
                      <span>{new Date(recording.createdAt).toLocaleString()} · {formatDuration(recording.durationMs)} · WEBM</span>
                    </div>
                    <button className="recording-download" onClick={() => downloadRecording(recording)}><Download size={16} /> Download</button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="recordings-empty">
                <Film size={30} />
                <h3>No recordings yet</h3>
                <p>Start a recording in a live room. Stop it to save it here for download.</p>
              </div>
            )}
          </section>
        </main>
      )}

      {screen === "community" && (
        <main className="main community-page">
          <header className="topbar">
            <h2>Community</h2>
            <button className="join-button" onClick={() => { setJoinError(""); setShowJoin(true); }}>Join by ID</button>
            <button className="create-button" onClick={() => setShowCreate(true)}>Create Room <ChevronRight size={16} /></button>
          </header>
          <section className="content">
            <div className="community-intro">
              <span className="eyebrow">PLAY TOGETHER</span>
              <h2>Find your next room.</h2>
              <p>Join a public live room or share an invite ID with someone you want to play with.</p>
            </div>
            <div className="section-heading community-section-heading">
              <div><span>OPEN TO JOIN</span><h2>Public rooms</h2></div>
              <span className="community-count">{rooms.length} {rooms.length === 1 ? "room" : "rooms"}</span>
            </div>
            {communityError && <p className="community-error" role="alert">{communityError}</p>}
            {rooms.length ? (
              <div className="community-room-list">
                {rooms.map((room) => (
                  <article className="community-room" key={room.id}>
                    <div className="community-room-avatar">{room.hostName.slice(0, 1).toUpperCase()}</div>
                    <div className="community-room-info">
                      <strong>{room.name}</strong>
                      <span>Hosted by {room.hostName} · ID {room.id}</span>
                    </div>
                    <span className="community-live"><i /> Live</span>
                    <span className="community-viewers"><Users size={14} /> {room.participants}</span>
                    <button className="community-join" onClick={() => joinRoom(room)}>Join room <ChevronRight size={15} /></button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="community-empty">
                <Users size={30} />
                <h3>No public rooms yet</h3>
                <p>Create a room for your friends, or join a private room using the ID shared by its host.</p>
                <button className="create-button" onClick={() => setShowCreate(true)}>Create the first room <ChevronRight size={16} /></button>
              </div>
            )}
          </section>
        </main>
      )}

      {screen === "settings" && (
        <main className="main settings-page">
          <header className="topbar"><h2>Settings</h2></header>
          <section className="content">
            <div className="settings-intro">
              <span className="eyebrow">YOUR EXPERIENCE</span>
              <h2>Make GameCast yours</h2>
              <p>These preferences are saved in this browser.</p>
            </div>
            <div className="settings-grid">
              <section className="settings-card">
                <div className="settings-card-heading"><Captions size={19} /><div><h3>Live captions</h3><p>Choose how speech captions appear.</p></div></div>
                <label className="settings-field">Spoken language
                  <select value={captionLanguage} onChange={(event) => updateCaptionLanguage(event.target.value)}>
                    <option value="en-US">English (United States)</option>
                    <option value="en-GB">English (United Kingdom)</option>
                    <option value="es-ES">Spanish</option>
                    <option value="fr-FR">French</option>
                    <option value="de-DE">German</option>
                    <option value="hi-IN">Hindi</option>
                    <option value="ja-JP">Japanese</option>
                    <option value="ar-SA">Arabic</option>
                    <option value="bn-BD">Bengali</option>
                    <option value="zh-CN">Chinese (Mandarin, Simplified)</option>
                    <option value="nl-NL">Dutch</option>
                    <option value="id-ID">Indonesian</option>
                    <option value="it-IT">Italian</option>
                    <option value="ko-KR">Korean</option>
                    <option value="pl-PL">Polish</option>
                    <option value="pt-BR">Portuguese (Brazil)</option>
                    <option value="ru-RU">Russian</option>
                    <option value="th-TH">Thai</option>
                    <option value="tr-TR">Turkish</option>
                    <option value="uk-UA">Ukrainian</option>
                    <option value="vi-VN">Vietnamese</option>
                  </select>
                </label>
                <p className="settings-note">With Deepgram configured, microphone audio is sent to its Nova-3 service, which automatically detects and transcribes among 55 supported languages, including code-switching. Without a Deepgram key, browser captions use the selected language and may be less accurate.</p>
                <label className="settings-field">Caption size
                  <select value={captionSize} onChange={(event) => updateCaptionSize(event.target.value)}>
                    <option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option>
                  </select>
                </label>
                <label className="settings-field">Caption position
                  <select value={captionPosition} onChange={(event) => updateCaptionPosition(event.target.value)}>
                    <option value="bottom">Bottom</option><option value="top">Top</option>
                  </select>
                </label>
                <label className="settings-toggle">
                  <input type="checkbox" checked={captionEnabled} onChange={(event) => updateCaptionEnabled(event.target.checked)} />
                  <span><strong>Show captions by default</strong><small>Display captions in live rooms.</small></span>
                </label>
              </section>

              <section className="settings-card">
                <div className="settings-card-heading"><Video size={19} /><div><h3>Room defaults</h3><p>Applied when you create a new room.</p></div></div>
                <label className="settings-field">Default room privacy
                  <select value={roomVisibility} onChange={(event) => updateRoomVisibility(event.target.value)}>
                    <option value="public">Public — anyone can join</option>
                    <option value="private">Private — share the room link or ID</option>
                  </select>
                </label>
                <div className="settings-note">Camera and microphone access are requested when you turn those devices on inside a room.</div>
              </section>

              <section className="settings-card account-settings">
                <div className="settings-card-heading"><Users size={19} /><div><h3>Account</h3><p>Signed in to GameCast.</p></div></div>
                <div className="account-summary"><div className="avatar">{user.name.slice(0, 1).toUpperCase()}</div><div><strong>{user.name}</strong><span>{user.email}</span></div></div>
                <button className="signout-button" onClick={logout}>Sign out</button>
              </section>
            </div>
          </section>
        </main>
      )}

      {screen === "room" && activeRoom && (
        <main className="stream-room">
          <header className="room-header">
            <div className="room-title">
              <span className="live-dot" /> <strong>{activeRoom.name}</strong><small>{activeRoom.participants} watching</small>
              <button className="room-id-button" onClick={copyRoomId} title="Copy room ID">
                <span>ID: {activeRoom.id}</span><Copy size={14} />{copiedRoomId ? "Copied" : "Copy ID"}
              </button>
              <button className="room-link-button" onClick={copyRoomLink} title="Copy invite link">
                <Link2 size={14} />{copiedRoomLink ? "Link copied" : "Share link"}
              </button>
            </div>
            <div className="room-actions">
              <button className="people-toggle" aria-controls="room-side-panel" onClick={() => {
                setRoomPanel("people");
                setRoomPanelOpen((open) => !open);
              }}><Users size={16} /> People <span>{participants.length}</span></button>
              <button className="room-captions-button" onClick={() => downloadTranscript("vtt")}><Download size={16} /> Captions</button>
              <button onClick={() => navigateTo("dashboard")}>Leave room</button>
            </div>
          </header>
          <div className="room-layout">
            <section className="stage" ref={stageRef}>
              {livekit && !livekit.demo ? (
                <LiveKitRoom
                  serverUrl={livekit.url}
                  token={livekit.token}
                  connect
                  data-lk-theme="default"
                  onConnected={() => setLivekitConnected(true)}
                  onDisconnected={() => setLivekitConnected(false)}
                  onError={(error) => {
                    setLivekitConnected(false);
                    setLivekitError(error.message);
                  }}
                >
                  <LiveKitStage
                    onAudioTracksChange={setRecordingAudioTracks}
                    onParticipantsChange={setParticipants}
                    onMicrophoneEnabledChange={handleLiveKitMicrophoneChange}
                    isConnected={livekitConnected}
                    livekitError={livekitError}
                    microphoneEnabled={microphoneEnabled}
                    screenEnabled={screenEnabled}
                    screenStream={screenStreamRef.current}
                    onFallbackMicrophoneToggle={toggleMicrophone}
                    onFallbackScreenShareToggle={toggleScreenShare}
                    onLeaveRoom={() => navigateTo("dashboard")}
                  />
                </LiveKitRoom>
              ) : (
                <div className="demo-stage">
                  <div className="stage-grid" />
                  <div className="demo-notice" role="status">
                    Preview only: other people cannot see this camera.
                    {livekitError && <span>{livekitError}</span>}
                    {!livekitError && <> Start the LiveKit service to share video between browsers.</>}
                  </div>
                  {screenEnabled ? (
                    <video ref={screenRef} className="screen-preview" muted autoPlay playsInline />
                  ) : cameraEnabled ? (
                    <video ref={cameraRef} className="camera-preview" muted autoPlay playsInline />
                  ) : (
                    <div className="demo-participant">
                      <div className="demo-avatar">{activeRoom.hostName.slice(0, 1)}</div>
                      <strong>{activeRoom.hostName}</strong>
                    </div>
                  )}
                  {cameraEnabled && (
                    <div className="camera-name"><span /> {activeRoom.hostName}</div>
                  )}
                  {mediaError && <div className="media-error">{mediaError}</div>}
                  <div className="stage-controls">
                    <button className={microphoneEnabled ? "control-enabled" : ""} title={microphoneEnabled ? "Mute microphone" : "Enable microphone"} onClick={toggleMicrophone}><Mic size={18} /></button>
                    <button className={cameraEnabled ? "control-enabled" : ""} title={cameraEnabled ? "Turn camera off" : "Turn camera on"} onClick={startCamera}><Video size={18} /></button>
                    <button className={screenEnabled ? "control-enabled" : ""} title="Share screen" onClick={toggleScreenShare}><MonitorUp size={18} /></button>
                    <button className="end-call" onClick={() => navigateTo("dashboard")}>End</button>
                  </div>
                </div>
              )}
              {captionEnabled && (
                <div className={`captions-overlay caption-position-${captionPosition} caption-size-${captionSize}`}>
                  {captions.slice(-2).map((caption) => (
                    <p key={caption.id}><strong>{caption.speaker}</strong> {caption.text}</p>
                  ))}
                </div>
              )}
            </section>
            <aside id="room-side-panel" className={`chat-panel${roomPanelOpen ? " mobile-open" : ""}${roomPanel === "people" ? " people-open" : ""}`}>
              <div className="chat-tabs" role="tablist" aria-label="Room panel">
                <button role="tab" aria-selected={roomPanel === "chat"} className={roomPanel === "chat" ? "active" : ""} onClick={() => {
                  setRoomPanel("chat");
                  setRoomPanelOpen(true);
                }}>Chat</button>
                <button role="tab" aria-selected={roomPanel === "people"} className={roomPanel === "people" ? "active" : ""} onClick={() => {
                  setRoomPanel("people");
                  setRoomPanelOpen(true);
                }}>People <span>{participants.length}</span></button>
                <button className="mobile-panel-close" aria-label="Close room panel" onClick={() => setRoomPanelOpen(false)}><X size={16} /></button>
              </div>
              {roomPanel === "chat" ? (
                <>
                  <div className="chat-list">
                    {chat.map((message) => (
                      <div className="chat-message" key={message.id}>
                        <div className="avatar tiny">{message.user.slice(0, 1)}</div>
                        <p><strong>{message.user}</strong><span>{message.text}</span></p>
                      </div>
                    ))}
                  </div>
                  <form className="chat-compose" onSubmit={submitChat}>
                    <input value={chatText} onChange={(event) => setChatText(event.target.value)} placeholder="Send a message" />
                    <button>Send</button>
                  </form>
                </>
              ) : (
                <div className="people-list" role="tabpanel">
                  {participants.map((participant) => (
                    <div className="people-row" key={participant.identity}>
                      <div className="avatar tiny">{participant.name.slice(0, 1).toUpperCase()}</div>
                      <div><strong>{participant.name}</strong><span>{participant.isLocal ? "You" : "In room"}</span></div>
                    </div>
                  ))}
                  {participants.length === 0 && <p className="people-empty">No one is connected yet.</p>}
                </div>
              )}
            </aside>
          </div>
          <div className="caption-toolbar">
            <button className={isRecording ? "recording-active" : ""} onClick={isRecording ? stopRecording : startRecording}>
              {isRecording ? <Square size={15} /> : <CircleDot size={17} />}
              {isRecording ? "Stop & save" : "Record stream"}
            </button>
            <button className={captionEnabled ? "enabled" : ""} onClick={() => updateCaptionEnabled(!captionEnabled)}><Captions size={17} /> Live captions</button>
            <button onClick={generateDemoCaption}><AudioLines size={17} /> Generate test caption</button>
            <button onClick={() => downloadTranscript("txt")}><Download size={17} /> Transcript</button>
            <button onClick={() => downloadTranscript("vtt")}><Captions size={17} /> Captions</button>
            <button onClick={() => downloadTranscript("srt")}>SRT</button>
            {(recordingError || recordingMessage) && <span className={recordingError ? "recording-status error" : "recording-status"}>{recordingError || recordingMessage}</span>}
            {livekit && !livekit.demo && mediaError && <span className="recording-status error" role="status">{mediaError}</span>}
          </div>
        </main>
      )}

      {screen === "transcripts" && (
        <main className="main transcripts-page">
          <header className="topbar"><h2>Transcript library</h2></header>
          <section className="content">
            <div className="transcript-export-actions" aria-label="Download transcript formats">
              <button onClick={() => downloadTranscript("txt")}><Download size={16} /> Download transcript</button>
              <button onClick={() => downloadTranscript("vtt")}><Captions size={16} /> Download captions</button>
              <button onClick={() => downloadTranscript("srt")}><Download size={16} /> Download SRT</button>
            </div>
            <div className="transcript-list">
              {captions.filter((caption) => caption.isFinal).map((caption) => (
                <div className="transcript-row" key={caption.id}><div className="avatar small">{caption.speaker.slice(0, 1)}</div><div><strong>{caption.speaker}</strong><p>{caption.text}</p></div><button aria-label={`Download ${caption.speaker} transcript`} onClick={() => downloadTranscript("txt", [caption])}><Download size={16} /></button></div>
              ))}
            </div>
          </section>
        </main>
      )}

      {showCreate && (
        <div className="modal-backdrop" onMouseDown={() => setShowCreate(false)}>
          <form className="modal" onSubmit={createRoom} onMouseDown={(event) => event.stopPropagation()}>
            <button type="button" className="modal-close" onClick={() => setShowCreate(false)}><X size={18} /></button>
            <span className="eyebrow">NEW BROADCAST</span>
            <h2>Create a live room</h2>
            <label>Room name<input value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="Friday night ranked" required /></label>
            <label>Room privacy
              <select value={roomVisibility} onChange={(event) => updateRoomVisibility(event.target.value)}><option value="public">Public — everyone can join</option><option value="private">Private — invite only</option></select>
            </label>
            {createRoomError && <p className="join-error" role="alert">{createRoomError}</p>}
            <button className="modal-submit" type="submit">Go live <ChevronRight size={16} /></button>
          </form>
        </div>
      )}

      {showJoin && (
        <div className="modal-backdrop" onMouseDown={() => setShowJoin(false)}>
          <form className="modal" onSubmit={joinRoomById} onMouseDown={(event) => event.stopPropagation()}>
            <button type="button" className="modal-close" onClick={() => setShowJoin(false)}><X size={18} /></button>
            <span className="eyebrow">JOIN A ROOM</span>
            <h2>Enter a room ID</h2>
            <p className="join-help">Ask the host to share their room ID, then enter it here.</p>
            <label>Room ID<input value={joinRoomId} onChange={(event) => setJoinRoomId(event.target.value)} placeholder="game-a1b2c3" autoFocus required /></label>
            {joinError && <p className="join-error" role="alert">{joinError}</p>}
            <button className="modal-submit" type="submit">Join room <ChevronRight size={16} /></button>
          </form>
        </div>
      )}
    </div>
  );
}

function LoginScreen({ onSubmit, message, initialMode }: {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  message: string;
  initialMode: "login" | "register";
}) {
  const [mode, setMode] = useState(initialMode);
  return (
    <main className="login-page">
      <div className="login-brand"><span className="brand-mark"><Radio size={19} /></span><strong>GAMECAST</strong></div>
      <div className="login-card">
        <span className="eyebrow">{mode === "login" ? "WELCOME BACK" : "CREATE ACCOUNT"}</span>
        <h1>{mode === "login" ? "Enter the arena" : "Join GameCast"}</h1>
        <p>{mode === "login" ? "Sign in to stream, meet, and collaborate." : "Create your creator profile and go live."}</p>
        {message && <p className="join-error" role="status">{message}</p>}
        <form onSubmit={onSubmit}>
          <input type="hidden" name="mode" value={mode} />
          {mode === "register" && <label>Display name<input name="name" placeholder="Nova" required /></label>}
          <label>Email<input name="email" type="email" placeholder="you@example.com" required /></label>
          <label>Password<input name="password" type="password" placeholder="At least 6 characters" required /></label>
          <button type="submit">{mode === "login" ? "Sign in" : "Create account"} <ChevronRight size={17} /></button>
        </form>
        <button className="switch-mode" onClick={() => setMode(mode === "login" ? "register" : "login")}>
          {mode === "login" ? "New to GameCast? Create an account" : "Already have an account? Sign in"}
        </button>
      </div>
      <div className="login-art"><div className="login-orb"><Radio size={52} /></div></div>
    </main>
  );
}

function LiveKitStage({
  onAudioTracksChange,
  onParticipantsChange,
  onMicrophoneEnabledChange,
  isConnected,
  livekitError,
  microphoneEnabled,
  screenEnabled,
  screenStream,
  onFallbackMicrophoneToggle,
  onFallbackScreenShareToggle,
  onLeaveRoom,
}: {
  onAudioTracksChange: (tracks: MediaStreamTrack[]) => void;
  onParticipantsChange: (participants: RoomParticipant[]) => void;
  onMicrophoneEnabledChange: (enabled: boolean, track: MediaStreamTrack | null) => void;
  isConnected: boolean;
  livekitError: string;
  microphoneEnabled: boolean;
  screenEnabled: boolean;
  screenStream: MediaStream | null;
  onFallbackMicrophoneToggle: () => void;
  onFallbackScreenShareToggle: () => Promise<void>;
  onLeaveRoom: () => void;
}) {
  const tracks = useTracks(
    [Track.Source.Camera, Track.Source.ScreenShare, Track.Source.Microphone],
    { onlySubscribed: false },
  );
  const participants = useParticipants();
  const { localParticipant, isMicrophoneEnabled } = useLocalParticipant();
  const microphoneChangeHandlerRef = useRef(onMicrophoneEnabledChange);
  const localMicrophoneTrack = localParticipant.getTrackPublication(Track.Source.Microphone)
    ?.track?.mediaStreamTrack || null;
  const [cameraError, setCameraError] = useState("");
  const [starting, setStarting] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreenShareEnabled, setLocalScreenShareEnabled] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const screenPreviewRef = useRef<HTMLVideoElement>(null);
  const videoTracks = tracks.filter(
    (track) => track.source === Track.Source.Camera || track.source === Track.Source.ScreenShare,
  );
  const remoteTracks = videoTracks.filter((track) => track.participant.identity !== localParticipant.identity);
  const screenShareActive = screenEnabled || localScreenShareEnabled;

  useEffect(() => {
    const audioTracks = tracks
      .filter((track) => track.source === Track.Source.Microphone)
      .map((track) => track.publication.track?.mediaStreamTrack)
      .filter((track): track is MediaStreamTrack => Boolean(track));
    onAudioTracksChange(audioTracks);
  }, [tracks, onAudioTracksChange]);

  useEffect(() => {
    onParticipantsChange(participants.map((participant) => ({
      identity: participant.identity,
      name: participant.name || participant.identity,
      isLocal: participant.isLocal,
    })));
  }, [participants, onParticipantsChange]);

  useEffect(() => {
    microphoneChangeHandlerRef.current = onMicrophoneEnabledChange;
  }, [onMicrophoneEnabledChange]);

  useEffect(() => {
    microphoneChangeHandlerRef.current(isMicrophoneEnabled, localMicrophoneTrack);
  }, [isMicrophoneEnabled, localMicrophoneTrack]);

  useEffect(() => {
    if (!videoRef.current || !localStream) return;
    videoRef.current.srcObject = localStream;
    videoRef.current.play().catch((error: unknown) => {
      setCameraError(error instanceof Error ? error.message : "Could not display the camera preview.");
    });
  }, [localStream]);

  useEffect(() => {
    if (!screenPreviewRef.current || !screenStream) return;
    screenPreviewRef.current.srcObject = screenStream;
    screenPreviewRef.current.play().catch((error: unknown) => {
      setCameraError(error instanceof Error ? error.message : "Could not display the shared screen preview.");
    });
  }, [screenStream]);

  useEffect(() => () => {
    localStream?.getTracks().forEach((track) => track.stop());
  }, [localStream]);

  async function enableCamera() {
    setStarting(true);
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      setLocalStream(stream);
      await localParticipant.publishTrack(stream.getVideoTracks()[0], { source: Track.Source.Camera });
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "Could not start the camera.");
    } finally {
      setStarting(false);
    }
  }

  async function disableCamera() {
    if (!localStream) return;
    const track = localStream.getVideoTracks()[0];
    try {
      await localParticipant.unpublishTrack(track);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "Could not stop the camera stream.");
    } finally {
      localStream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
      setLocalStream(null);
    }
  }

  async function toggleStageMicrophone() {
    if (!isConnected) {
      await onFallbackMicrophoneToggle();
      return;
    }
    try {
      await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "Could not toggle the microphone.");
    }
  }

  async function toggleStageScreenShare() {
    if (!isConnected) {
      await onFallbackScreenShareToggle();
      return;
    }
    const enabled = !localScreenShareEnabled;
    try {
      await localParticipant.setScreenShareEnabled(enabled);
      setLocalScreenShareEnabled(enabled);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "Could not toggle screen sharing.");
    }
  }

  return (
    <LayoutContextProvider>
      <div className="livekit-stage">
        {screenEnabled && screenStream ? (
          <video ref={screenPreviewRef} className="screen-preview" muted autoPlay playsInline />
        ) : null}
        {localStream && remoteTracks.length === 0 ? (
          <video ref={videoRef} className="livekit-local-video" autoPlay muted playsInline />
        ) : videoTracks.length > 0 ? (
          <GridLayout tracks={videoTracks} className="livekit-video-grid">
            <ParticipantTile />
          </GridLayout>
        ) : (
          <div className="livekit-empty">
            <strong>Your camera is not on yet.</strong>
            {cameraError && <span>{cameraError}</span>}
            <button onClick={enableCamera} disabled={starting}>
              {starting ? "Starting camera…" : "Turn camera on"}
            </button>
          </div>
        )}
        {localStream && cameraError && <div className="media-error livekit-publish-error">{cameraError}</div>}
        {!isConnected && (
          <div className="demo-notice" role="status">
            Preview only: other people cannot see this camera.
            {livekitError ? <span>{livekitError}</span> : <> Start the LiveKit service to share video between browsers.</>}
          </div>
        )}
        <div className="stage-controls">
          <button
            className={(microphoneEnabled || isMicrophoneEnabled) ? "control-enabled" : ""}
            onClick={() => { void toggleStageMicrophone(); }}
            title={(microphoneEnabled || isMicrophoneEnabled) ? "Turn microphone off" : "Turn microphone on"}
            aria-label={(microphoneEnabled || isMicrophoneEnabled) ? "Turn microphone off" : "Turn microphone on"}
            aria-pressed={microphoneEnabled || isMicrophoneEnabled}
          ><Mic size={18} /></button>
          <button
            className={localStream ? "control-enabled" : ""}
            onClick={() => { void (localStream ? disableCamera() : enableCamera()); }}
            title={localStream ? "Turn camera off" : "Turn camera on"}
            aria-label={localStream ? "Turn camera off" : "Turn camera on"}
            aria-pressed={Boolean(localStream)}
            disabled={starting}
          ><Video size={18} /></button>
          <button
            className={screenShareActive ? "control-enabled" : ""}
            onClick={() => { void toggleStageScreenShare(); }}
            title={screenShareActive ? "Stop sharing screen" : "Share screen"}
            aria-label={screenShareActive ? "Stop sharing screen" : "Share screen"}
            aria-pressed={screenShareActive}
          ><MonitorUp size={18} /></button>
          <button className="end-call" onClick={onLeaveRoom}>End</button>
        </div>
        <RoomAudioRenderer />
      </div>
    </LayoutContextProvider>
  );
}

export default App;
