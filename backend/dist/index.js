import dotenv from "dotenv";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { AccessToken } from "livekit-server-sdk";
import WebSocket, { WebSocketServer } from "ws";
dotenv.config({
    path: [
        fileURLToPath(new URL("../../.env", import.meta.url)),
        fileURLToPath(new URL("../.env", import.meta.url)),
    ],
});
const app = express();
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:5173" }));
app.use(express.json());
app.use(morgan("dev"));
const port = Number(process.env.API_PORT || 4000);
const jwtSecret = process.env.JWT_SECRET || "gamecast-development-secret";
const users = new Map();
const rooms = new Map();
const captions = new Map();
const chat = new Map();
const roomId = (value) => typeof value === "string" ? value : "";
const registerSchema = z.object({
    name: z.string().min(2),
    email: z.string().email(),
    password: z.string().min(6),
});
function auth(req, res, next) {
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    if (!token)
        return res.status(401).json({ error: "Authentication required" });
    try {
        req.user = jwt.verify(token, jwtSecret);
        next();
    }
    catch {
        res.status(401).json({ error: "Invalid or expired token" });
    }
}
app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "gamecast-api" }));
app.post("/api/auth/register", async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success)
        return res.status(400).json({ error: parsed.error.flatten() });
    if ([...users.values()].some((u) => u.email === parsed.data.email)) {
        return res.status(409).json({ error: "Email already registered" });
    }
    const id = crypto.randomUUID();
    const user = { id, name: parsed.data.name, email: parsed.data.email, passwordHash: await bcrypt.hash(parsed.data.password, 10) };
    users.set(id, user);
    const token = jwt.sign({ sub: id, name: user.name, email: user.email }, jwtSecret, { expiresIn: "7d" });
    res.status(201).json({ token, user: { id, name: user.name, email: user.email } });
});
app.post("/api/auth/login", async (req, res) => {
    const { email, password } = req.body;
    const user = [...users.values()].find((u) => u.email === email);
    if (!user || !password || !(await bcrypt.compare(password, user.passwordHash))) {
        return res.status(401).json({ error: "Invalid email or password" });
    }
    const token = jwt.sign({ sub: user.id, name: user.name, email: user.email }, jwtSecret, { expiresIn: "7d" });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email } });
});
app.get("/api/rooms", auth, (_req, res) => res.json([...rooms.values()].filter((room) => room.visibility === "public")));
app.get("/api/rooms/:roomId", auth, (req, res) => {
    const room = rooms.get(roomId(req.params.roomId));
    if (!room)
        return res.status(404).json({ error: "Room not found. Check the ID and try again." });
    res.json(room);
});
app.post("/api/rooms", auth, (req, res) => {
    const user = req.user;
    const name = z.string().min(2).max(80).safeParse(req.body.name);
    if (!name.success)
        return res.status(400).json({ error: "Room name is required" });
    let id = "";
    do {
        id = `game-${Math.random().toString(36).slice(2, 8)}`;
    } while (rooms.has(id));
    const room = {
        id,
        name: name.data,
        hostId: user.sub,
        hostName: user.name,
        visibility: req.body.visibility === "private" ? "private" : "public",
        status: "live",
        participants: 1,
        createdAt: new Date().toISOString(),
    };
    rooms.set(id, room);
    res.status(201).json(room);
});
app.post("/api/rooms/:roomId/token", auth, (req, res) => {
    const user = req.user;
    const roomName = roomId(req.params.roomId);
    const livekitUrl = process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!livekitUrl || !apiKey || !apiSecret) {
        return res.json({
            demo: true,
            livekitUrl: "",
            token: "",
            roomName,
            identity: user.sub,
            message: "LiveKit is not configured. Camera and microphone are local previews only.",
        });
    }
    const at = new AccessToken(apiKey, apiSecret, { identity: user.sub, name: user.name });
    at.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
    res.json({ livekitUrl, token: at.toJwt(), roomName, identity: user.sub });
});
app.post("/api/captions/session", auth, (req, res) => {
    if (!process.env.DEEPGRAM_API_KEY?.trim()) {
        return res.status(503).json({ error: "Deepgram is not configured. Add DEEPGRAM_API_KEY to the project .env file." });
    }
    const user = req.user;
    const token = jwt.sign({ scope: "caption-stream" }, jwtSecret, { subject: String(user.sub), expiresIn: "60s" });
    res.json({ token });
});
app.post("/api/rooms/:roomId/chat", auth, (req, res) => {
    const user = req.user;
    const message = z.string().trim().min(1).max(500).safeParse(req.body.message);
    if (!message.success)
        return res.status(400).json({ error: "Message is invalid" });
    const item = { id: crypto.randomUUID(), user: user.name, text: message.data, createdAt: new Date().toISOString() };
    const id = roomId(req.params.roomId);
    const roomChat = chat.get(id) || [];
    roomChat.push(item);
    chat.set(id, roomChat.slice(-200));
    res.status(201).json(item);
});
app.get("/api/rooms/:roomId/chat", auth, (req, res) => res.json(chat.get(roomId(req.params.roomId)) || []));
app.post("/api/rooms/:roomId/captions", auth, (req, res) => {
    const user = req.user;
    const caption = z.object({ text: z.string().min(1), isFinal: z.boolean().optional(), start: z.number().optional() }).safeParse(req.body);
    if (!caption.success)
        return res.status(400).json({ error: "Caption is invalid" });
    const item = { id: crypto.randomUUID(), speaker: user.name, text: caption.data.text, isFinal: caption.data.isFinal ?? true, start: caption.data.start ?? 0, createdAt: new Date().toISOString() };
    const id = roomId(req.params.roomId);
    const roomCaptions = captions.get(id) || [];
    roomCaptions.push(item);
    captions.set(id, roomCaptions.slice(-500));
    res.status(201).json(item);
});
app.get("/api/rooms/:roomId/captions", auth, (req, res) => res.json(captions.get(roomId(req.params.roomId)) || []));
app.get("/api/rooms/:roomId/transcript", auth, (req, res) => {
    const id = roomId(req.params.roomId);
    const items = (captions.get(id) || []).filter((item) => item.isFinal);
    const format = String(req.query.format || "txt");
    res.setHeader("Content-Disposition", `attachment; filename="${id}.${format}"`);
    if (format === "vtt") {
        res.type("text/vtt");
        return res.send(`WEBVTT\n\n${items.map((item, index) => `${index + 1}\n00:00:${String(index).padStart(2, "0")}.000 --> 00:00:${String(index + 4).padStart(2, "0")}.000\n${item.speaker}: ${item.text}\n`).join("\n")}`);
    }
    if (format === "srt") {
        res.type("text/plain");
        return res.send(items.map((item, index) => `${index + 1}\n00:00:${String(index).padStart(2, "0")},000 --> 00:00:${String(index + 4).padStart(2, "0")},000\n${item.speaker}: ${item.text}\n`).join("\n"));
    }
    res.type("text/plain").send(items.map((item) => `[${item.speaker}] ${item.text}`).join("\n"));
});
const server = createServer(app);
const captionWebSockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
function rejectUpgrade(socket, status, message) {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
}
server.on("upgrade", (request, socket, head) => {
    let requestUrl;
    try {
        requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    }
    catch {
        rejectUpgrade(socket, 400, "Bad Request");
        return;
    }
    if (requestUrl.pathname !== "/api/captions/stream") {
        socket.destroy();
        return;
    }
    const sessionToken = requestUrl.searchParams.get("token");
    try {
        if (!sessionToken)
            throw new Error("Missing speech session token.");
        const claims = jwt.verify(sessionToken, jwtSecret);
        if (typeof claims === "string" || claims.scope !== "caption-stream" || !claims.sub) {
            throw new Error("Invalid speech session token.");
        }
    }
    catch {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
    }
    const deepgramApiKey = process.env.DEEPGRAM_API_KEY?.trim();
    if (!deepgramApiKey) {
        rejectUpgrade(socket, 503, "Service Unavailable");
        return;
    }
    captionWebSockets.handleUpgrade(request, socket, head, (client) => {
        const deepgramUrl = new URL("wss://api.deepgram.com/v1/listen");
        deepgramUrl.searchParams.set("model", "nova-3");
        deepgramUrl.searchParams.set("language", "multi");
        deepgramUrl.searchParams.set("smart_format", "true");
        deepgramUrl.searchParams.set("interim_results", "true");
        deepgramUrl.searchParams.set("punctuate", "true");
        deepgramUrl.searchParams.set("endpointing", "300");
        deepgramUrl.searchParams.set("redact_usage", "true");
        const defaultKeyterms = [
            "GameCast",
            "LiveKit",
            "Twitch",
            "YouTube",
            "Discord",
            "Fortnite",
            "Minecraft",
            "Valorant",
            "Apex Legends",
            "Counter-Strike",
            "League of Legends",
            "Call of Duty",
            "Roblox",
            "Overwatch",
        ];
        const customKeyterms = (process.env.DEEPGRAM_KEYTERMS || "")
            .split(",")
            .map((term) => term.trim())
            .filter(Boolean);
        [...new Set([...defaultKeyterms, ...customKeyterms])].slice(0, 100).forEach((term) => {
            deepgramUrl.searchParams.append("keyterm", term);
        });
        const deepgram = new WebSocket(deepgramUrl, {
            headers: { Authorization: `Token ${deepgramApiKey}` },
        });
        deepgram.on("open", () => {
            if (client.readyState === WebSocket.OPEN)
                client.send(JSON.stringify({ type: "ready" }));
            else
                deepgram.close();
        });
        deepgram.on("message", (data) => {
            if (client.readyState === WebSocket.OPEN)
                client.send(data.toString());
        });
        deepgram.on("error", () => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(JSON.stringify({ type: "error", message: "Deepgram could not process this audio stream." }));
                client.close(1011, "Speech provider error");
            }
        });
        deepgram.on("close", (code) => {
            if (client.readyState === WebSocket.OPEN) {
                client.close(code === 1000 ? 1000 : 1011, "Speech provider disconnected");
            }
        });
        client.on("message", (data, isBinary) => {
            if (deepgram.readyState !== WebSocket.OPEN)
                return;
            if (isBinary) {
                deepgram.send(data, { binary: true });
                return;
            }
            let message;
            try {
                message = JSON.parse(data.toString());
            }
            catch {
                return;
            }
            if (message.type === "CloseStream" || message.type === "KeepAlive") {
                deepgram.send(JSON.stringify(message));
            }
        });
        client.on("close", () => {
            if (deepgram.readyState === WebSocket.OPEN)
                deepgram.close();
        });
        client.on("error", () => {
            if (deepgram.readyState < WebSocket.CLOSING)
                deepgram.close();
        });
    });
});
server.listen(port, () => console.log(`GameCast API listening on http://localhost:${port}`));
