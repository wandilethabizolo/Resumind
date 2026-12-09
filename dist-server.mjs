// server.ts
import "dotenv/config";
import http from "http";
import path4 from "path";
import zlib from "zlib";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";

// src/server/routes/auth.ts
import crypto2 from "crypto";
import { Router } from "express";
import { z } from "zod";

// src/lib/firebase-admin.ts
import { initializeApp, getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

// firebase-applet-config.json
var firebase_applet_config_default = {
  projectId: "resumind-7d057",
  appId: "1:218767129130:web:fc6947fbfadc89a16ca153",
  apiKey: "AIzaSyCAq0E3frLHCeJ_R0pb3GjydxxOMyYTJOU",
  authDomain: "resumind-7d057.firebaseapp.com",
  firestoreDatabaseId: "ai-studio-5c0e3569-e9d7-4589-a8db-3e481ef8cec1",
  storageBucket: "resumind-7d057.firebasestorage.app",
  messagingSenderId: "218767129130",
  measurementId: "",
  oAuthClientId: "218767129130-lji4kd8mg28bk22t1j9n9g64j8f3pl5v.apps.googleusercontent.com",
  recaptchaSiteKey: ""
};

// src/lib/firebase-admin.ts
if (!getApps().length) {
  initializeApp({
    projectId: firebase_applet_config_default.projectId
  });
}
var adminAuth = getAuth();

// src/shared/ids.ts
function numericIdFromUid(uid) {
  let hash = 2166136261;
  for (let i = 0; i < uid.length; i++) {
    hash ^= uid.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = (hash >>> 0) % 2147483e3;
  return positive + 1e3;
}
var idCounter = 0;
function nextNumericId() {
  idCounter = (idCounter + 1) % 1e3;
  return Date.now() * 1e3 + idCounter;
}

// src/server/middleware/auth.ts
var BOOTSTRAPPED_ADMIN_EMAIL = "wandilethabizolo@gmail.com";
function buildUserFromToken(decoded) {
  const email = (decoded.email || `${decoded.uid}@resumind.local`).toLowerCase();
  const fullName = typeof decoded.name === "string" && decoded.name.trim() || email.split("@")[0] || "ResuMind Member";
  const isBootstrappedAdmin = email === BOOTSTRAPPED_ADMIN_EMAIL && Boolean(decoded.email_verified);
  return {
    id: numericIdFromUid(decoded.uid),
    uid: decoded.uid,
    email,
    fullName: fullName.slice(0, 120),
    role: isBootstrappedAdmin ? "superadmin" : "user",
    status: "active",
    mfaEnabled: false,
    emailVerified: Boolean(decoded.email_verified ?? false)
  };
}
async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Authentication required" });
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return res.status(401).json({ error: "Authentication required" });
  }
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
    if (code === "auth/id-token-expired") {
      return res.status(401).json({
        error: "Authentication token expired",
        code: "TOKEN_EXPIRED"
      });
    }
    console.warn("Firebase token verification rejected:", code || "invalid-token");
    return res.status(401).json({ error: "Invalid or expired authentication token" });
  }
  req.firebaseUser = decoded;
  req.dbUser = buildUserFromToken(decoded);
  next();
}
function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (!allowedRoles.includes(req.dbUser.role)) {
      return res.status(403).json({ error: "Insufficient platform permissions" });
    }
    next();
  };
}
function requireOrgRole(_allowedOrgRoles) {
  return async (req, res, next) => {
    if (!req.dbUser) {
      return res.status(401).json({ error: "Authentication required" });
    }
    const orgId = Number(req.params.id || req.params.orgId || req.body?.organizationId);
    if (!Number.isInteger(orgId) || orgId <= 0) {
      return res.status(400).json({ error: "Invalid organization ID" });
    }
    next();
  };
}

// src/server/services/audit.ts
function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) {
    return fwd.split(",")[0].trim();
  }
  return req.ip || "unknown";
}

// src/server/services/limits.ts
var USER_LIMITS = {
  MAX_CVS_PER_USER: 10,
  MAX_CV_TOTAL_BYTES: 50 * 1024 * 1024,
  // 50 MB total across CV vault
  MAX_CONNECTION_INVITES_PER_DAY: 30,
  MAX_ACTIVE_SESSIONS_PER_USER: 8
};

// src/server/services/totp.ts
import crypto from "crypto";
var BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function generateTotpSecret(length = 20) {
  const bytes = crypto.randomBytes(length);
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    output += BASE32_ALPHABET[bytes[i] % 32];
  }
  return output;
}
function base32Decode(encoded) {
  const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = value << 5 | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push(value >>> bits - 8 & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
function generateTotpCode(secret, timeStepOffset = 0) {
  const key = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1e3 / 30) + timeStepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = (hmac[offset] & 127) << 24 | (hmac[offset + 1] & 255) << 16 | (hmac[offset + 2] & 255) << 8 | hmac[offset + 3] & 255;
  const otp = binary % 1e6;
  return otp.toString().padStart(6, "0");
}
function verifyTotpCode(secret, code) {
  const normalized = code.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return false;
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(secret, offset);
    const a = Buffer.from(normalized, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  return false;
}
function buildOtpAuthUri(email, secret) {
  const issuer = encodeURIComponent("ResuMind");
  const label = encodeURIComponent(`ResuMind:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
}

// src/server/routes/auth.ts
var router = Router();
var userSessionsMap = /* @__PURE__ */ new Map();
var pendingMfaSecrets = /* @__PURE__ */ new Map();
var activeMfaSecrets = /* @__PURE__ */ new Map();
var nextSessionId = 1;
router.post("/session", requireAuth, async (req, res) => {
  const dbUser = req.dbUser;
  const existingKey = typeof req.headers["x-session-key"] === "string" ? req.headers["x-session-key"] : "";
  const list = userSessionsMap.get(dbUser.id) || [];
  const now = /* @__PURE__ */ new Date();
  let active = list.find(
    (s) => existingKey && s.sessionKey === existingKey && !s.revoked && new Date(s.expiresAt) > now
  );
  if (active) {
    active.lastActiveAt = now.toISOString();
  } else {
    const validActive = list.filter((s) => !s.revoked && new Date(s.expiresAt) > now);
    if (validActive.length >= USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER) {
      validActive.slice(0, validActive.length - USER_LIMITS.MAX_ACTIVE_SESSIONS_PER_USER + 1).forEach((s) => {
        s.revoked = true;
      });
    }
    const newSession = {
      id: nextSessionId++,
      userId: dbUser.id,
      sessionKey: crypto2.randomBytes(24).toString("hex"),
      userAgent: (req.headers["user-agent"] || "").slice(0, 255),
      ipAddress: getClientIp(req),
      mfaVerified: true,
      revoked: false,
      lastActiveAt: now.toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1e3).toISOString(),
      createdAt: now.toISOString()
    };
    list.unshift(newSession);
    userSessionsMap.set(dbUser.id, list.slice(0, 25));
    active = newSession;
  }
  res.json({
    sessionKey: active.sessionKey,
    mfaVerified: active.mfaVerified,
    user: {
      ...dbUser,
      mfaEnabled: activeMfaSecrets.has(dbUser.uid)
    },
    profile: null,
    organizations: [],
    unreadNotifications: 0,
    unreadMessages: 0
  });
});
router.get("/sessions", requireAuth, async (req, res) => {
  const currentKey = req.headers["x-session-key"] || "";
  const rows = (userSessionsMap.get(req.dbUser.id) || []).map((s) => ({
    id: s.id,
    userAgent: s.userAgent,
    ipAddress: s.ipAddress,
    mfaVerified: s.mfaVerified,
    revoked: s.revoked,
    lastActiveAt: s.lastActiveAt,
    expiresAt: s.expiresAt,
    createdAt: s.createdAt,
    isCurrent: s.sessionKey === currentKey
  }));
  res.json({ sessions: rows });
});
router.post("/sessions/:id/revoke", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid session ID" });
  }
  const list = userSessionsMap.get(req.dbUser.id) || [];
  const target = list.find((s) => s.id === id);
  if (!target) {
    return res.status(404).json({ error: "Session not found" });
  }
  target.revoked = true;
  res.json({ revoked: true });
});
router.post("/sessions/revoke-others", requireAuth, async (req, res) => {
  const currentKey = req.headers["x-session-key"] || "";
  const list = userSessionsMap.get(req.dbUser.id) || [];
  for (const s of list) {
    if (s.sessionKey !== currentKey) {
      s.revoked = true;
    }
  }
  res.json({ revokedOthers: true });
});
router.post("/logout", requireAuth, async (req, res) => {
  const sessionKey = req.headers["x-session-key"];
  if (typeof sessionKey === "string") {
    const list = userSessionsMap.get(req.dbUser.id) || [];
    const target = list.find((s) => s.sessionKey === sessionKey);
    if (target) target.revoked = true;
  }
  res.json({ loggedOut: true });
});
router.get("/export", requireAuth, async (req, res) => {
  res.json({
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    account: req.dbUser
  });
});
router.post("/mfa/setup", requireAuth, async (req, res) => {
  const dbUser = req.dbUser;
  const secret = generateTotpSecret();
  pendingMfaSecrets.set(dbUser.uid, { secret, exp: Date.now() + 15 * 60 * 1e3 });
  const otpauthUri = buildOtpAuthUri(dbUser.email, secret);
  res.json({ secret, otpauthUri });
});
router.post("/mfa/verify", requireAuth, async (req, res) => {
  const schema = z.object({
    code: z.string().min(6).max(12),
    secret: z.string().min(10).max(64).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Enter the 6-digit verification code from your authenticator app." });
  }
  const dbUser = req.dbUser;
  const pending = pendingMfaSecrets.get(dbUser.uid);
  const candidateSecret = (pending && pending.exp > Date.now() ? pending.secret : null) || parsed.data.secret || null;
  if (!candidateSecret) {
    return res.status(400).json({ error: "Initialize 2FA setup before verifying a code." });
  }
  if (!verifyTotpCode(candidateSecret, parsed.data.code)) {
    return res.status(400).json({ error: "Invalid verification code. Check your authenticator clock and try again." });
  }
  pendingMfaSecrets.delete(dbUser.uid);
  activeMfaSecrets.set(dbUser.uid, candidateSecret);
  res.json({ mfaEnabled: true });
});
router.post("/mfa/disable", requireAuth, async (req, res) => {
  const schema = z.object({ code: z.string().min(6).max(12) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Enter your current 6-digit authenticator code to disable 2FA." });
  }
  const dbUser = req.dbUser;
  const secret = activeMfaSecrets.get(dbUser.uid);
  if (secret && !verifyTotpCode(secret, parsed.data.code)) {
    return res.status(400).json({ error: "Invalid 6-digit authenticator code." });
  }
  activeMfaSecrets.delete(dbUser.uid);
  pendingMfaSecrets.delete(dbUser.uid);
  res.json({ mfaEnabled: false });
});
router.delete("/account", requireAuth, async (req, res) => {
  const dbUser = req.dbUser;
  userSessionsMap.delete(dbUser.id);
  pendingMfaSecrets.delete(dbUser.uid);
  activeMfaSecrets.delete(dbUser.uid);
  res.json({ deleted: true });
});
var auth_default = router;

// src/server/routes/profiles.ts
import { Router as Router2 } from "express";
import { z as z2 } from "zod";
var router2 = Router2();
router2.get("/", requireAuth, async (_req, res) => {
  res.json({ profiles: [] });
});
router2.get("/trending", requireAuth, async (_req, res) => {
  res.json({ keywords: [] });
});
router2.post("/trending", requireAuth, async (req, res) => {
  const parsed = z2.object({ query: z2.string().trim().min(2).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid search query" });
  }
  res.status(201).json({ recorded: true });
});
router2.get("/:id", requireAuth, async (req, res) => {
  const targetUserId = Number(req.params.id);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid profile user ID" });
  }
  return res.status(404).json({ error: "Profile not found" });
});
router2.put("/me", requireAuth, async (req, res) => {
  res.json({ profile: null, fullName: req.dbUser.fullName });
});
var profiles_default = router2;

// src/server/routes/network.ts
import { Router as Router3 } from "express";
import { z as z3 } from "zod";
var router3 = Router3();
router3.get("/overview", requireAuth, async (_req, res) => {
  res.json({
    connections: [],
    incomingRequests: [],
    outgoingRequests: [],
    suggestions: [],
    blockedUsers: [],
    followingIds: []
  });
});
router3.post("/connect", requireAuth, async (req, res) => {
  const parsed = z3.object({ recipientId: z3.number().int().positive() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid recipientId" });
  }
  res.status(201).json({
    connection: {
      id: nextNumericId(),
      requesterId: req.dbUser.id,
      recipientId: parsed.data.recipientId,
      status: "pending"
    }
  });
});
router3.post("/requests/:id/respond", requireAuth, async (req, res) => {
  const connectionId = Number(req.params.id);
  const parsed = z3.object({ action: z3.enum(["accept", "reject"]) }).safeParse(req.body);
  if (!Number.isInteger(connectionId) || connectionId <= 0 || !parsed.success) {
    return res.status(400).json({ error: "Invalid request parameters" });
  }
  res.json({
    connection: {
      id: connectionId,
      status: parsed.data.action === "accept" ? "accepted" : "rejected"
    }
  });
});
router3.delete("/connections/:targetUserId", requireAuth, async (req, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
    return res.status(400).json({ error: "Invalid user ID" });
  }
  res.json({ removed: true });
});
router3.post("/follow/:targetUserId", requireAuth, async (req, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0 || targetUserId === req.dbUser.id) {
    return res.status(400).json({ error: "Invalid user ID" });
  }
  res.json({ following: true });
});
router3.post("/block/:targetUserId", requireAuth, async (req, res) => {
  const targetUserId = Number(req.params.targetUserId);
  if (!Number.isInteger(targetUserId) || targetUserId <= 0 || targetUserId === req.dbUser.id) {
    return res.status(400).json({ error: "Invalid user ID" });
  }
  res.json({ blocked: true });
});
router3.delete("/block/:targetUserId", requireAuth, async (_req, res) => {
  res.json({ unblocked: true });
});
var network_default = router3;

// src/server/routes/feed.ts
import { Router as Router4 } from "express";
import crypto3 from "crypto";
import fs from "fs";
import path2 from "path";
import multer from "multer";

// src/server/services/fileStore.ts
import path from "path";
function resolveSafeDiskPath(baseDir, storageKey) {
  if (!storageKey) return null;
  const safeName = path.basename(storageKey);
  if (!safeName || safeName === "." || safeName === "..") return null;
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) return null;
  return resolved;
}

// src/server/socket.ts
import { Server as SocketIOServer } from "socket.io";
var ioInstance = null;
function initializeSocketServer(httpServer, allowedOrigins) {
  ioInstance = new SocketIOServer(httpServer, {
    destroyUpgrade: false,
    cors: {
      origin: allowedOrigins.length ? allowedOrigins : true,
      credentials: true
    }
  });
  ioInstance.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || (socket.handshake.headers.authorization?.replace("Bearer ", "") ?? "");
      if (!token) {
        return next(new Error("Authentication token required"));
      }
      const decoded = await adminAuth.verifyIdToken(token);
      socket.data.userId = numericIdFromUid(decoded.uid);
      socket.data.uid = decoded.uid;
      next();
    } catch (err) {
      const code = typeof err === "object" && err && "code" in err ? String(err.code) : "";
      if (code === "auth/id-token-expired") {
        return next(new Error("TOKEN_EXPIRED"));
      }
      console.warn(
        "Socket auth rejected:",
        code || (err instanceof Error ? err.message : "unknown error")
      );
      next(new Error("Invalid authentication token"));
    }
  });
  ioInstance.on("connection", (socket) => {
    const userId = socket.data.userId;
    socket.join(`user:${userId}`);
    socket.on("conversation:join", (conversationId, ack) => {
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        ack?.(false);
        return;
      }
      socket.join(`conversation:${conversationId}`);
      ack?.(true);
    });
    socket.on("conversation:leave", (conversationId) => {
      if (Number.isInteger(conversationId) && conversationId > 0) {
        socket.leave(`conversation:${conversationId}`);
      }
    });
    socket.on(
      "conversation:typing",
      (payload) => {
        const conversationId = Number(payload?.conversationId);
        if (!Number.isInteger(conversationId) || conversationId <= 0) return;
        const room = `conversation:${conversationId}`;
        if (!socket.rooms.has(room)) {
          socket.join(room);
        }
        socket.to(room).emit("conversation:typing", {
          conversationId,
          userId,
          isTyping: Boolean(payload?.isTyping)
        });
      }
    );
  });
  return ioInstance;
}
function emitToUser(userId, event, payload) {
  ioInstance?.to(`user:${userId}`).emit(event, payload);
}
function emitToConversation(conversationId, event, payload) {
  ioInstance?.to(`conversation:${conversationId}`).emit(event, payload);
}
function emitToAll(event, payload) {
  ioInstance?.emit(event, payload);
}

// src/server/routes/feed.ts
var router4 = Router4();
var MAX_VIDEO_DURATION_SECONDS = 180;
var MAX_VIDEO_BYTES = 65 * 1024 * 1024;
var VIDEO_UPLOAD_DIR = path2.resolve(process.cwd(), "uploads", "videos");
fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });
var VIDEO_EXT_MIME = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".ogg": "video/ogg",
  ".ogv": "video/ogg"
};
var ALLOWED_VIDEO_MIMES = /* @__PURE__ */ new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "video/ogg",
  "application/ogg"
]);
var videoStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });
    cb(null, VIDEO_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path2.extname(file.originalname || "").toLowerCase();
    const safeExt = ext in VIDEO_EXT_MIME ? ext : ".mp4";
    cb(null, `${crypto3.randomUUID()}${safeExt}`);
  }
});
var uploadVideo = multer({
  storage: videoStorage,
  limits: { fileSize: MAX_VIDEO_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path2.extname(file.originalname || "").toLowerCase();
    const mime = (file.mimetype || "").toLowerCase();
    if (ALLOWED_VIDEO_MIMES.has(mime) || ext in VIDEO_EXT_MIME) {
      cb(null, true);
    } else {
      cb(new Error("Unsupported video format. Upload MP4, WebM, MOV, or OGG video."));
    }
  }
});
function parseMvhdDuration(buf) {
  const idx = buf.indexOf("mvhd");
  if (idx < 4 || idx + 28 >= buf.length) return null;
  const version = buf[idx + 4];
  if (version === 0 && idx + 24 <= buf.length) {
    const timescale = buf.readUInt32BE(idx + 16);
    const duration = buf.readUInt32BE(idx + 20);
    if (timescale > 0 && duration > 0) return duration / timescale;
  } else if (version === 1 && idx + 36 <= buf.length) {
    const timescale = buf.readUInt32BE(idx + 24);
    const durHi = buf.readUInt32BE(idx + 28);
    const durLo = buf.readUInt32BE(idx + 32);
    const duration = durHi * 2 ** 32 + durLo;
    if (timescale > 0 && duration > 0) return duration / timescale;
  }
  return null;
}
function inspectMp4DurationSeconds(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const chunkSize = Math.min(512 * 1024, stat.size);
    const fd = fs.openSync(filePath, "r");
    try {
      const head = Buffer.alloc(chunkSize);
      fs.readSync(fd, head, 0, chunkSize, 0);
      const fromHead = parseMvhdDuration(head);
      if (fromHead !== null) return fromHead;
      if (stat.size > chunkSize) {
        const tailStart = Math.max(0, stat.size - chunkSize);
        const tail = Buffer.alloc(stat.size - tailStart);
        fs.readSync(fd, tail, 0, tail.length, tailStart);
        return parseMvhdDuration(tail);
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
  }
  return null;
}
router4.get("/", requireAuth, async (_req, res) => {
  res.json({
    posts: [],
    hasMore: false,
    totalMatching: 0,
    trendingTopics: [],
    suggestedOrganizations: []
  });
});
router4.post("/media/video", requireAuth, (req, res) => {
  uploadVideo.single("video")(req, res, async (err) => {
    if (err) {
      const msg = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE" ? "Video file exceeds the 65 MB upload limit." : err instanceof Error ? err.message : "Unable to upload video.";
      return res.status(400).json({ error: msg });
    }
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: "No video file attached." });
    }
    const clientDuration = Number(req.body?.durationSeconds);
    const detectedDuration = inspectMp4DurationSeconds(file.path);
    const effectiveDuration = detectedDuration ?? clientDuration;
    if (!Number.isFinite(clientDuration) || clientDuration <= 0 || clientDuration > MAX_VIDEO_DURATION_SECONDS || detectedDuration !== null && detectedDuration > MAX_VIDEO_DURATION_SECONDS + 0.5) {
      fs.unlink(file.path, () => {
      });
      return res.status(400).json({
        error: "Videos cannot exceed 3 minutes (180 seconds)."
      });
    }
    return res.status(201).json({
      videoUrl: `/api/feed/media/video/${file.filename}`,
      durationSeconds: Math.min(MAX_VIDEO_DURATION_SECONDS, Math.max(1, Math.round(effectiveDuration)))
    });
  });
});
router4.get("/media/video/:filename", requireAuth, async (req, res) => {
  try {
    const filename = String(req.params.filename || "");
    if (!/^[a-f0-9-]+\.(mp4|webm|mov|m4v|ogv|ogg)$/i.test(filename)) {
      return res.status(400).json({ error: "Invalid video filename" });
    }
    const filePath = resolveSafeDiskPath(VIDEO_UPLOAD_DIR, filename);
    if (!filePath) {
      return res.status(400).json({ error: "Invalid video path" });
    }
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Video not found" });
    }
    const stat = fs.statSync(filePath);
    const ext = path2.extname(filename).toLowerCase();
    const contentType = VIDEO_EXT_MIME[ext] || "video/mp4";
    const range = req.headers.range;
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    if (range) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!match) {
        return res.status(416).end();
      }
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
      res.setHeader("Content-Length", end - start + 1);
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }
    res.setHeader("Content-Length", stat.size);
    return fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error("Video stream error:", err);
    return res.status(500).json({ error: "Unable to stream video" });
  }
});
router4.post("/notify-new-post", requireAuth, async (req, res) => {
  const postId = Number(req.body?.postId);
  if (Number.isInteger(postId) && postId > 0) {
    emitToAll("post:new", {
      postId,
      authorId: req.dbUser.id,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  res.json({ emitted: true });
});
router4.post("/", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use Firestore posts API" });
});
router4.patch("/:id", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Post not found" });
});
router4.delete("/:id", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Post not found" });
});
router4.post("/:id/react", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Post not found" });
});
router4.post("/:id/save", requireAuth, async (_req, res) => {
  res.json({ saved: true });
});
router4.post("/:id/track", requireAuth, async (_req, res) => {
  res.json({ tracked: false, viewsCount: 0, clicksCount: 0 });
});
router4.get("/:id/analytics", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Post not found" });
});
router4.get("/:id/comments", requireAuth, async (_req, res) => {
  res.json({ comments: [] });
});
router4.post("/:id/comments", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Post not found" });
});
router4.post("/comments/:commentId/like", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Comment not found" });
});
router4.delete("/comments/:commentId", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Comment not found" });
});
var feed_default = router4;

// src/server/routes/jobs.ts
import { Router as Router5 } from "express";
import { z as z4 } from "zod";

// src/server/services/notificationsDispatch.ts
function escapeIcsText(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}
function formatIcsUtc(date) {
  const iso = date.toISOString();
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}
function buildInterviewIcs(params) {
  const start = params.scheduledAt;
  const end = new Date(start.getTime() + (params.durationMinutes ?? 45) * 60 * 1e3);
  const summary = `Interview: ${params.jobTitle} \u2014 ${params.organizationName}`;
  const descriptionLines = [
    `Candidate: ${params.candidateName}`,
    `Format: ${params.interviewType}`,
    params.locationOrLink ? `Join / Location: ${params.locationOrLink}` : "",
    params.notes ? `Notes: ${params.notes}` : ""
  ].filter(Boolean).join("\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ResuMind//Recruitment Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:resumind-interview-${params.interviewId}@resumind.app`,
    `DTSTAMP:${formatIcsUtc(/* @__PURE__ */ new Date())}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(descriptionLines)}`,
    params.locationOrLink ? `LOCATION:${escapeIcsText(params.locationOrLink)}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
    ""
  ].filter(Boolean).join("\r\n");
}

// src/server/routes/jobs.ts
var router5 = Router5();
router5.get("/", requireAuth, async (_req, res) => {
  res.json({ jobs: [] });
});
router5.get("/applications/me", requireAuth, async (_req, res) => {
  res.json({ applications: [] });
});
router5.post("/interviews/ics", requireAuth, async (req, res) => {
  const schema = z4.object({
    interviewId: z4.number().int().positive(),
    jobTitle: z4.string().min(1).max(200),
    organizationName: z4.string().min(1).max(200),
    candidateName: z4.string().max(160).optional(),
    interviewType: z4.string().min(1).max(40).default("video"),
    scheduledAt: z4.string().min(4),
    locationOrLink: z4.string().max(500).optional(),
    notes: z4.string().max(2e3).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid calendar invite payload" });
  }
  const scheduledDate = new Date(parsed.data.scheduledAt);
  if (Number.isNaN(scheduledDate.getTime())) {
    return res.status(400).json({ error: "Invalid interview date/time" });
  }
  const ics = buildInterviewIcs({
    interviewId: parsed.data.interviewId,
    jobTitle: parsed.data.jobTitle,
    organizationName: parsed.data.organizationName,
    candidateName: parsed.data.candidateName || req.dbUser.fullName,
    interviewType: parsed.data.interviewType,
    scheduledAt: scheduledDate,
    locationOrLink: parsed.data.locationOrLink || "",
    notes: parsed.data.notes || ""
  });
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="resumind-interview-${parsed.data.interviewId}.ics"`
  );
  res.send(ics);
});
router5.get("/interviews/:interviewId/ics", requireAuth, async (req, res) => {
  const interviewId = Number(req.params.interviewId);
  if (!Number.isInteger(interviewId) || interviewId <= 0) {
    return res.status(400).json({ error: "Invalid interview ID" });
  }
  return res.status(404).json({ error: "Interview not found" });
});
router5.post("/:id/save", requireAuth, async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: "Invalid job ID" });
  }
  res.json({ saved: true });
});
router5.post("/:id/apply", requireAuth, async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json({ error: "Invalid job ID" });
  }
  res.status(404).json({ error: "Job vacancy is not open for applications" });
});
router5.post("/applications/:appId/withdraw", requireAuth, async (req, res) => {
  const appId = Number(req.params.appId);
  if (!Number.isInteger(appId) || appId <= 0) {
    return res.status(400).json({ error: "Invalid application ID" });
  }
  res.status(404).json({ error: "Application not found" });
});
var jobs_default = router5;

// src/server/routes/employers.ts
import { Router as Router6 } from "express";
import { z as z5 } from "zod";

// src/server/services/gemini.ts
import { GoogleGenAI, Type } from "@google/genai";
function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
var FAIR_USE_LIMIT_PER_HOUR = 40;
var FAIR_USE_LIMIT_PER_DAY = 120;
var inFlightAiUsers = /* @__PURE__ */ new Set();
var aiUsageHistory = /* @__PURE__ */ new Map();
async function withAiConcurrencyLock(userId, fn) {
  if (inFlightAiUsers.has(userId)) {
    const err = new Error(
      "Another AI request is currently running for your account. Please wait a moment."
    );
    err.status = 429;
    throw err;
  }
  inFlightAiUsers.add(userId);
  try {
    return await fn();
  } finally {
    inFlightAiUsers.delete(userId);
  }
}
function getRecentTimestamps(userId) {
  const oneDayAgo = Date.now() - 24 * 60 * 60 * 1e3;
  const recent = (aiUsageHistory.get(userId) || []).filter((ts) => ts >= oneDayAgo);
  if (recent.length === 0) {
    aiUsageHistory.delete(userId);
  } else {
    aiUsageHistory.set(userId, recent);
  }
  return recent;
}
async function getAiFairUseStats(userId) {
  const oneHourAgo = Date.now() - 60 * 60 * 1e3;
  const recent = getRecentTimestamps(userId);
  const used = recent.filter((ts) => ts >= oneHourAgo).length;
  const dailyUsed = recent.length;
  return {
    used,
    limit: FAIR_USE_LIMIT_PER_HOUR,
    remaining: Math.max(0, FAIR_USE_LIMIT_PER_HOUR - used),
    dailyUsed,
    dailyLimit: FAIR_USE_LIMIT_PER_DAY,
    dailyRemaining: Math.max(0, FAIR_USE_LIMIT_PER_DAY - dailyUsed)
  };
}
async function enforceAiFairUse(userId, _feature) {
  const stats = await getAiFairUseStats(userId);
  if (stats.used >= FAIR_USE_LIMIT_PER_HOUR) {
    const err = new Error(
      "Fair-use hourly rate limit reached for AI tools. Please try again shortly."
    );
    err.status = 429;
    throw err;
  }
  if (stats.dailyUsed >= FAIR_USE_LIMIT_PER_DAY) {
    const err = new Error(
      `Daily AI fair-use limit reached (${FAIR_USE_LIMIT_PER_DAY} calls per 24 hours). Please try again tomorrow.`
    );
    err.status = 429;
    throw err;
  }
  const recent = getRecentTimestamps(userId);
  recent.push(Date.now());
  aiUsageHistory.set(userId, recent);
  return {
    used: stats.used + 1,
    limit: FAIR_USE_LIMIT_PER_HOUR,
    remaining: Math.max(0, FAIR_USE_LIMIT_PER_HOUR - (stats.used + 1)),
    dailyUsed: stats.dailyUsed + 1,
    dailyLimit: FAIR_USE_LIMIT_PER_DAY,
    dailyRemaining: Math.max(0, FAIR_USE_LIMIT_PER_DAY - (stats.dailyUsed + 1))
  };
}
async function generateInterviewQuestionsWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Generate 5 realistic interview questions for a ${params.experienceLevel} level "${params.targetRole}" candidate.
${params.background ? `Candidate background:
${params.background}` : ""}
Mix behavioral, technical/domain, and problem-solving questions.`,
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            category: { type: Type.STRING },
            question: { type: Type.STRING }
          },
          required: ["id", "category", "question"]
        }
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "[]").trim());
  return Array.isArray(parsed) ? parsed.map((q, idx) => ({
    id: String(q.id || `q-${idx + 1}`),
    category: String(q.category || "General"),
    question: String(q.question || "")
  })) : [];
}
async function draftJobDescriptionWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Draft an inclusive, structured job vacancy for a company hiring in ${params.location}, ${params.country}.
Role Title: ${params.title}
Department: ${params.department}
Employment Type: ${params.employmentType}
Experience Level: ${params.experienceLevel}
Additional Hiring Context: ${params.notes || "Standard role scope"}

Return clear, non-discriminatory role responsibilities and objective skill/experience requirements ready for recruiter review.`,
    config: {
      systemInstruction: "You are an HR recruitment specialist. Write clear, objective job descriptions and requirements without biased or exclusionary language.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, description: "Role overview and key responsibilities." },
          requirements: {
            type: Type.STRING,
            description: "Objective qualifications, technical skills, and experience criteria."
          }
        },
        required: ["description", "requirements"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  return {
    description: String(parsed.description ?? ""),
    requirements: String(parsed.requirements ?? "")
  };
}
async function explainCandidateMatchWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Provide an advisory, explainable skills and experience comparison between this role and candidate profile/CV.
Do NOT make hiring decisions, reject candidates, or reference protected characteristics.

Role Title: ${params.jobTitle}
Role Description: ${params.jobDescription}
Role Requirements: ${params.jobRequirements || "Not specified"}

Candidate Headline: ${params.candidateHeadline}
Listed Skills: ${params.candidateSkills.join(", ") || "None listed"}
Submitted CV Extract:
${params.cvText.slice(0, 6e3) || "No CV text attached"}`,
    config: {
      systemInstruction: "You provide transparent, advisory skill-gap explanations for human recruiters. Focus strictly on job-relevant skills, experience evidence, and interview follow-up topics.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          matchSummary: { type: Type.STRING },
          matchedSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
          missingEvidence: { type: Type.ARRAY, items: { type: Type.STRING } },
          interviewFocusAreas: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ["matchSummary", "matchedSkills", "missingEvidence", "interviewFocusAreas"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  return {
    matchSummary: String(parsed.matchSummary ?? ""),
    matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills.map(String) : [],
    missingEvidence: Array.isArray(parsed.missingEvidence) ? parsed.missingEvidence.map(String) : [],
    interviewFocusAreas: Array.isArray(parsed.interviewFocusAreas) ? parsed.interviewFocusAreas.map(String) : []
  };
}
async function extractTextFromPdfWithGemini(buffer) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: [
      {
        inlineData: {
          mimeType: "application/pdf",
          data: buffer.toString("base64")
        }
      },
      "Extract all readable text from this resume/CV PDF faithfully in plain text, preserving section headings, dates, job titles, companies, education, and skills. Do not add commentary or invent missing lines."
    ]
  });
  return (response.text ?? "").trim();
}
async function analyzeCvJobMatchWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Analyze how well this candidate's resume/CV and profile align with the target job vacancy.
Give an honest, constructive, evidence-based match assessment for the candidate.

Target Role: ${params.targetJobTitle}
Role Description:
${params.jobDescription.slice(0, 5e3)}
Role Requirements:
${(params.jobRequirements || "Not specified").slice(0, 3e3)}

Candidate Headline: ${params.candidateHeadline || "Not provided"}
Candidate Listed Skills: ${(params.candidateSkills || []).join(", ") || "None listed"}
Candidate Summary: ${(params.candidateAbout || "").slice(0, 1200) || "Not provided"}
Candidate CV Text:
${params.cvText.slice(0, 8e3) || "No CV file text provided"}`,
    config: {
      systemInstruction: "You are an experienced executive career strategist and ATS specialist. Evaluate CV-to-job alignment objectively using only evidence present in the candidate CV/profile vs. the job requirements.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          matchScore: {
            type: Type.INTEGER,
            description: "Overall alignment score from 0 to 100 based on skills, experience, and domain fit."
          },
          summary: {
            type: Type.STRING,
            description: "Concise 2-3 sentence executive summary of job fit."
          },
          strengths: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Matched qualifications, skills, and achievements backed by the CV."
          },
          weaknesses: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Missing skills, experience gaps, or unclear evidence relative to the role."
          },
          recommendations: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Concrete actions to improve candidacy or CV before applying."
          },
          tailoredBullets: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "3-5 rewritten impact-focused CV bullet points tailored to this specific vacancy."
          },
          matchNotes: {
            type: Type.STRING,
            description: "Short positioning advice for the cover note and recruiter outreach."
          }
        },
        required: [
          "matchScore",
          "summary",
          "strengths",
          "weaknesses",
          "recommendations",
          "tailoredBullets",
          "matchNotes"
        ]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  const rawScore = Number(parsed.matchScore ?? 0);
  const matchScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : 0;
  return {
    matchScore,
    summary: String(parsed.summary ?? ""),
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [],
    weaknesses: Array.isArray(parsed.weaknesses) ? parsed.weaknesses.map(String) : [],
    recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations.map(String) : [],
    tailoredBullets: Array.isArray(parsed.tailoredBullets) ? parsed.tailoredBullets.map(String) : [],
    matchNotes: String(parsed.matchNotes ?? "")
  };
}
async function coachJobSeekerWithGemini(params) {
  const ai = getAiClient();
  const historyTranscript = params.history.slice(-10).map((m) => `${m.role === "user" ? "Candidate" : "Coach"}: ${m.text}`).join("\n");
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `You are coaching ${params.candidateName}.
Focus Area: ${params.focusArea || "General Career & Job Strategy"}
Candidate Headline: ${params.candidateHeadline || "Not specified"}
Location: ${params.candidateLocation || "Not specified"}
Listed Skills: ${(params.candidateSkills || []).join(", ") || "None listed"}
${params.experiencesSummary ? `
Experience Highlights:
${params.experiencesSummary}` : ""}
${params.educationSummary ? `
Education:
${params.educationSummary}` : ""}
${params.recentMatchSummary ? `
Recent CV Job Match Gaps & Scores:
${params.recentMatchSummary}` : ""}
${params.recentInterviewSummary ? `
Recent Mock Interview Performance:
${params.recentInterviewSummary}` : ""}
${params.completedActionSteps?.length ? `
Action Steps Already Completed by Candidate:
- ${params.completedActionSteps.join("\n- ")}` : ""}
${params.pendingActionSteps?.length ? `
Open Pending Action Steps:
- ${params.pendingActionSteps.join("\n- ")}` : ""}
${params.cvText ? `
Active CV Extract:
${params.cvText.slice(0, 6e3)}` : "\nActive CV Extract: No CV uploaded yet."}
${params.targetJob ? `
Target Vacancy:
Role: ${params.targetJob.title} at ${params.targetJob.organizationName}
Description: ${params.targetJob.description.slice(0, 2500)}
Requirements: ${params.targetJob.requirements.slice(0, 1500)}` : ""}
${historyTranscript ? `
Recent Coaching Conversation:
${historyTranscript}` : ""}

Latest Candidate Question / Request:
${params.message}`,
    config: {
      systemInstruction: "You are ResuMind AI Job Coach, a pragmatic, encouraging, and deeply practical career coach. Ground every piece of advice in the candidate profile, work history, CV extract, match-gap findings, interview performance, completed action steps, and target vacancy when provided. Give specific wording, before/after CV bullet rewrites, quantifiable impact framing, salary/negotiation tactics, or interview prep rather than generic platitudes.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          threadTitle: {
            type: Type.STRING,
            description: "Short 3-6 word topic title summarizing this coaching session."
          },
          reply: {
            type: Type.STRING,
            description: "Clear, structured coaching response in markdown-free plain paragraphs or crisp bullet points."
          },
          actionSteps: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "2-4 immediate concrete next steps the candidate can execute today."
          },
          suggestedPrompts: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "2-3 natural follow-up questions the candidate might ask next."
          }
        },
        required: ["threadTitle", "reply", "actionSteps", "suggestedPrompts"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  return {
    threadTitle: String(parsed.threadTitle ?? "").trim() || "Career Coaching Session",
    reply: String(parsed.reply ?? ""),
    actionSteps: Array.isArray(parsed.actionSteps) ? parsed.actionSteps.map(String) : [],
    suggestedPrompts: Array.isArray(parsed.suggestedPrompts) ? parsed.suggestedPrompts.map(String) : []
  };
}
async function evaluateInterviewAnswerWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Evaluate a candidate's practice interview response.

Role: ${params.targetRole} (${params.experienceLevel} level)
Question Category: ${params.category}
Interview Question: ${params.question}
Candidate Answer:
${params.answer}
${params.cvText ? `
Candidate CV Reference:
${params.cvText.slice(0, 3500)}` : ""}`,
    config: {
      systemInstruction: "You are a senior hiring panel interviewer and interview coach. Evaluate answers using STAR clarity, technical/domain depth, concrete outcomes, and communication precision. If the score is below 7/10 or lacks measurable outcomes, provide a sharp single followUpQuestion to probe for stronger evidence.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          score: {
            type: Type.INTEGER,
            description: "Answer quality rating from 1 to 10."
          },
          evaluation: {
            type: Type.STRING,
            description: "Balanced assessment highlighting what worked well and what missed the mark."
          },
          improvements: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "2-4 specific ways to strengthen this answer or metrics to include."
          },
          followUpQuestion: {
            type: Type.STRING,
            description: "If score < 7, a focused follow-up interview probe asking for missing STAR metrics or technical specifics; empty string if score >= 7."
          }
        },
        required: ["score", "evaluation", "improvements", "followUpQuestion"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  const rawScore = Number(parsed.score ?? 5);
  const score = Number.isFinite(rawScore) ? Math.max(1, Math.min(10, Math.round(rawScore))) : 5;
  return {
    score,
    evaluation: String(parsed.evaluation ?? ""),
    improvements: Array.isArray(parsed.improvements) ? parsed.improvements.map(String) : [],
    followUpQuestion: score < 7 && typeof parsed.followUpQuestion === "string" && parsed.followUpQuestion.trim() ? parsed.followUpQuestion.trim() : void 0
  };
}
async function evaluateInterviewFollowUpWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Evaluate the candidate's follow-up interview clarification.

Role: ${params.targetRole} (${params.experienceLevel} level)
Original Question: ${params.originalQuestion}
Initial Answer: ${params.originalAnswer}
Follow-Up Probe: ${params.followUpQuestion}
Follow-Up Answer: ${params.followUpAnswer}`,
    config: {
      systemInstruction: "You are a senior hiring panel interviewer. Assess how effectively the candidate answered the follow-up probe with concrete evidence or metrics, and provide an updated overall score (1-10) for the full exchange.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          updatedScore: { type: Type.INTEGER },
          followUpFeedback: { type: Type.STRING }
        },
        required: ["updatedScore", "followUpFeedback"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  const rawScore = Number(parsed.updatedScore ?? 7);
  return {
    updatedScore: Number.isFinite(rawScore) ? Math.max(1, Math.min(10, Math.round(rawScore))) : 7,
    followUpFeedback: String(parsed.followUpFeedback ?? "")
  };
}
async function generateCoverLetterWithGemini(params) {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: `Write a crisp, persuasive, authentic cover note (150-240 words) for a job application. Do not use placeholders like [Your Name] or clich\xE9s.

Candidate Name: ${params.candidateName}
Headline: ${params.candidateHeadline || "Professional"}
Skills: ${(params.candidateSkills || []).join(", ") || "See CV"}
CV Extract:
${(params.cvText || "").slice(0, 5e3) || "No CV uploaded; rely on headline and skills."}

Target Role: ${params.jobTitle}
Employer: ${params.organizationName}
Job Description:
${params.jobDescription.slice(0, 3e3)}
Requirements:
${(params.jobRequirements || "").slice(0, 2e3)}`,
    config: {
      systemInstruction: "You are an expert career writer. Draft genuine, concise application cover notes that connect real evidence from the candidate CV/profile directly to the employer role.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          coverNote: { type: Type.STRING }
        },
        required: ["coverNote"]
      }
    }
  });
  const parsed = JSON.parse((response.text ?? "{}").trim());
  return {
    coverNote: String(parsed.coverNote ?? "")
  };
}

// src/server/routes/employers.ts
var router6 = Router6();
var ALL_ORG_ROLES = ["owner", "admin", "recruiter", "hiring_manager", "interviewer", "viewer"];
var RECRUITING_ROLES = ["owner", "admin", "recruiter"];
var INTERVIEW_FEEDBACK_ROLES = ["owner", "admin", "recruiter", "hiring_manager", "interviewer"];
router6.get("/", requireAuth, async (_req, res) => {
  res.json({ organizations: [] });
});
router6.post("/", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use Firestore organizations API" });
});
router6.patch("/:id", requireAuth, requireOrgRole(["owner", "admin"]), async (_req, res) => {
  res.status(404).json({ error: "Organization not found" });
});
router6.post("/:id/verify-request", requireAuth, requireOrgRole(["owner", "admin"]), async (_req, res) => {
  res.status(404).json({ error: "Organization not found" });
});
router6.get("/:id/members", requireAuth, requireOrgRole(ALL_ORG_ROLES), async (_req, res) => {
  res.json({ members: [] });
});
router6.post("/:id/members", requireAuth, requireOrgRole(["owner", "admin"]), async (_req, res) => {
  res.status(404).json({ error: "No registered ResuMind user found with that email" });
});
router6.delete("/:id/members/:memberId", requireAuth, requireOrgRole(["owner", "admin"]), async (_req, res) => {
  res.status(404).json({ error: "Team member not found" });
});
router6.patch("/:id/members/:memberId", requireAuth, requireOrgRole(["owner", "admin"]), async (_req, res) => {
  res.status(404).json({ error: "Team member not found" });
});
router6.get("/:id/jobs", requireAuth, requireOrgRole(ALL_ORG_ROLES), async (_req, res) => {
  res.json({ jobs: [] });
});
router6.post("/:id/jobs", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.status(404).json({ error: "Organization not found" });
});
router6.patch("/:id/jobs/:jobId", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.status(404).json({ error: "Job not found in this organization" });
});
router6.get("/:id/applications", requireAuth, requireOrgRole(ALL_ORG_ROLES), async (_req, res) => {
  res.json({ applications: [] });
});
router6.patch(
  "/:id/applications/:appId/stage",
  requireAuth,
  requireOrgRole(["owner", "admin", "recruiter", "hiring_manager"]),
  async (_req, res) => {
    res.status(404).json({ error: "Application not found for this organization" });
  }
);
router6.patch(
  "/:id/applications/:appId/notes",
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (_req, res) => {
    res.status(404).json({ error: "Application not found for this organization" });
  }
);
router6.get("/:id/talent", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.json({ candidates: [], total: 0, page: 1, totalPages: 1 });
});
router6.post("/:id/talent/:candidateId/invite", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.json({ invited: true });
});
router6.get("/:id/talent-pools", requireAuth, requireOrgRole(ALL_ORG_ROLES), async (_req, res) => {
  res.json({ pools: [] });
});
router6.post("/:id/talent-pools", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.status(404).json({ error: "Organization not found" });
});
router6.post("/:id/talent-pools/:poolId/members", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.status(404).json({ error: "Talent pool not found" });
});
router6.delete("/:id/talent-pools/:poolId/members/:memberId", requireAuth, requireOrgRole(RECRUITING_ROLES), async (_req, res) => {
  res.status(404).json({ error: "Talent pool not found" });
});
router6.get("/:id/interviews", requireAuth, requireOrgRole(ALL_ORG_ROLES), async (_req, res) => {
  res.json({ interviews: [] });
});
router6.post(
  "/:id/interviews",
  requireAuth,
  requireOrgRole(["owner", "admin", "recruiter", "hiring_manager"]),
  async (_req, res) => {
    res.status(404).json({ error: "Application not found for this organization" });
  }
);
router6.post("/interviews/ics", requireAuth, async (req, res) => {
  const schema = z5.object({
    interviewId: z5.number().int().positive(),
    jobTitle: z5.string().min(1).max(200),
    organizationName: z5.string().min(1).max(200),
    candidateName: z5.string().min(1).max(160),
    interviewType: z5.string().min(1).max(40).default("video"),
    scheduledAt: z5.string().min(4),
    locationOrLink: z5.string().max(500).optional(),
    notes: z5.string().max(2e3).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid calendar invite payload" });
  }
  const scheduledDate = new Date(parsed.data.scheduledAt);
  if (Number.isNaN(scheduledDate.getTime())) {
    return res.status(400).json({ error: "Invalid interview date/time" });
  }
  const ics = buildInterviewIcs({
    interviewId: parsed.data.interviewId,
    jobTitle: parsed.data.jobTitle,
    organizationName: parsed.data.organizationName,
    candidateName: parsed.data.candidateName,
    interviewType: parsed.data.interviewType,
    scheduledAt: scheduledDate,
    locationOrLink: parsed.data.locationOrLink || "",
    notes: parsed.data.notes || ""
  });
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="resumind-interview-${parsed.data.interviewId}.ics"`
  );
  res.send(ics);
});
router6.get(
  "/:id/interviews/:interviewId/ics",
  requireAuth,
  requireOrgRole(ALL_ORG_ROLES),
  async (req, res) => {
    const interviewId = Number(req.params.interviewId);
    if (!Number.isInteger(interviewId) || interviewId <= 0) {
      return res.status(400).json({ error: "Invalid interview ID" });
    }
    return res.status(404).json({ error: "Interview not found" });
  }
);
router6.patch(
  "/:id/interviews/:interviewId",
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (_req, res) => {
    res.status(404).json({ error: "Interview not found" });
  }
);
router6.post(
  "/:id/ai/job-draft",
  requireAuth,
  requireOrgRole(RECRUITING_ROLES),
  async (req, res) => {
    const schema = z5.object({
      title: z5.string().min(2).max(160),
      department: z5.string().max(120).default("General"),
      location: z5.string().max(120).default("Mbabane"),
      country: z5.string().max(120).default("Eswatini"),
      employmentType: z5.string().max(60).default("full-time"),
      experienceLevel: z5.string().max(60).default("mid"),
      notes: z5.string().max(1e3).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Job title required for AI draft" });
    }
    try {
      await enforceAiFairUse(req.dbUser.id, "recruiter_job_draft");
      const draft = await draftJobDescriptionWithGemini(parsed.data);
      res.json(draft);
    } catch (err) {
      const status = err?.status || 500;
      const msg = err instanceof Error ? err.message : "AI job draft failed";
      res.status(status).json({ error: msg });
    }
  }
);
router6.post(
  "/:id/ai/match-candidate",
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req, res) => {
    const schema = z5.object({
      applicationId: z5.number().int().positive().optional(),
      jobTitle: z5.string().min(1).max(200),
      jobDescription: z5.string().max(12e3).default(""),
      jobRequirements: z5.string().max(8e3).default(""),
      candidateHeadline: z5.string().max(240).default(""),
      candidateSkills: z5.array(z5.string()).max(60).default([]),
      cvText: z5.string().max(45e3).default("")
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Valid candidate/job comparison payload required" });
    }
    try {
      await enforceAiFairUse(req.dbUser.id, "recruiter_candidate_match");
      const result = await explainCandidateMatchWithGemini({
        jobTitle: parsed.data.jobTitle,
        jobDescription: parsed.data.jobDescription,
        jobRequirements: parsed.data.jobRequirements,
        candidateHeadline: parsed.data.candidateHeadline,
        candidateSkills: parsed.data.candidateSkills,
        cvText: parsed.data.cvText
      });
      res.json(result);
    } catch (err) {
      const status = err?.status || 500;
      const msg = err instanceof Error ? err.message : "AI candidate match failed";
      res.status(status).json({ error: msg });
    }
  }
);
router6.post(
  "/:id/ai/interview-questions",
  requireAuth,
  requireOrgRole(INTERVIEW_FEEDBACK_ROLES),
  async (req, res) => {
    const schema = z5.object({
      applicationId: z5.number().int().positive().optional(),
      targetRole: z5.string().min(1).max(200),
      experienceLevel: z5.string().max(40).default("mid"),
      background: z5.string().max(8e3).optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Valid targetRole required for interview questions" });
    }
    try {
      await enforceAiFairUse(req.dbUser.id, "recruiter_interview_questions");
      const questions = await generateInterviewQuestionsWithGemini({
        targetRole: parsed.data.targetRole,
        experienceLevel: parsed.data.experienceLevel,
        background: parsed.data.background
      });
      res.json({ questions });
    } catch (err) {
      const status = err?.status || 500;
      const msg = err instanceof Error ? err.message : "AI interview question generator failed";
      res.status(status).json({ error: msg });
    }
  }
);
router6.get(
  "/:id/analytics",
  requireAuth,
  requireOrgRole(["owner", "admin", "recruiter", "hiring_manager"]),
  async (_req, res) => {
    res.json({
      totalJobs: 0,
      publishedJobs: 0,
      totalApplications: 0,
      upcomingInterviews: 0,
      completedInterviews: 0,
      byStage: {},
      byDepartment: [],
      byJob: [],
      conversionRates: { shortlistRate: 0, interviewRate: 0, hireRate: 0 },
      suggestedCandidates: [],
      recentActivity: []
    });
  }
);
var employers_default = router6;

// src/server/routes/messaging.ts
import { Router as Router7 } from "express";
import { z as z6 } from "zod";
var router7 = Router7();
router7.get("/", requireAuth, async (_req, res) => {
  res.json({
    conversations: [],
    totalUnreadMessages: 0,
    readReceiptsEnabled: true
  });
});
router7.post("/", requireAuth, async (req, res) => {
  const parsed = z6.object({ recipientId: z6.number().int().positive() }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid recipientId" });
  }
  res.status(404).json({ error: "Use Firestore client messaging endpoint" });
});
router7.get("/:id/messages", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: "Invalid conversation ID" });
  }
  res.json({ messages: [], hasMore: false });
});
router7.post("/:id/messages", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  const parsed = z6.object({ content: z6.string().min(1).max(3e3) }).safeParse(req.body);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !parsed.success) {
    return res.status(400).json({ error: "Invalid message payload" });
  }
  res.status(404).json({ error: "Use Firestore client messaging endpoint" });
});
router7.post("/:id/accept", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: "Invalid conversation ID" });
  }
  res.json({ accepted: true });
});
router7.post("/:id/read", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: "Invalid conversation ID" });
  }
  const readAt = (/* @__PURE__ */ new Date()).toISOString();
  emitToConversation(conversationId, "conversation:read", {
    conversationId,
    userId: req.dbUser.id,
    readAt
  });
  res.json({ read: true, readAt, readReceiptsEnabled: true });
});
router7.post("/:id/notify-socket", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  const schema = z6.object({
    peerUserId: z6.number().int().positive(),
    message: z6.record(z6.string(), z6.unknown())
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !parsed.success) {
    return res.status(400).json({ error: "Invalid socket notification payload" });
  }
  emitToConversation(conversationId, "message:new", parsed.data.message);
  emitToUser(parsed.data.peerUserId, "message:new", parsed.data.message);
  emitToUser(parsed.data.peerUserId, "notification:new", { type: "message" });
  res.json({ emitted: true });
});
router7.delete("/:id/messages/:messageId", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  const messageId = Number(req.params.messageId);
  if (!Number.isInteger(conversationId) || conversationId <= 0 || !Number.isInteger(messageId) || messageId <= 0) {
    return res.status(400).json({ error: "Invalid conversation or message ID" });
  }
  emitToConversation(conversationId, "message:deleted", { conversationId, messageId });
  res.json({ deleted: true, messageId });
});
router7.delete("/:id", requireAuth, async (req, res) => {
  const conversationId = Number(req.params.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) {
    return res.status(400).json({ error: "Invalid conversation ID" });
  }
  res.json({ deleted: true, dismissed: true });
});
var messaging_default = router7;

// src/server/routes/notifications.ts
import { Router as Router8 } from "express";
var router8 = Router8();
router8.get("/", requireAuth, async (_req, res) => {
  res.json({ notifications: [] });
});
router8.post("/:id/read", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid notification ID" });
  }
  res.json({ read: true });
});
router8.post("/read-all", requireAuth, async (_req, res) => {
  res.json({ readAll: true });
});
var notifications_default = router8;

// src/server/routes/reports.ts
import { Router as Router9 } from "express";
import { z as z7 } from "zod";
var router9 = Router9();
var STAFF_ROLES = ["moderator", "admin", "superadmin"];
router9.get("/", requireAuth, requireRole(STAFF_ROLES), async (_req, res) => {
  res.json({ reports: [] });
});
router9.post("/", requireAuth, async (req, res) => {
  const schema = z7.object({
    targetType: z7.enum(["post", "comment", "user", "job", "organization", "message"]),
    targetId: z7.number().int().positive(),
    reason: z7.string().min(3).max(200),
    details: z7.string().max(2e3).default("")
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid report submission" });
  }
  res.status(201).json({
    report: {
      id: nextNumericId(),
      reporterId: req.dbUser.id,
      ...parsed.data,
      status: "open",
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    }
  });
});
router9.patch("/:id", requireAuth, requireRole(STAFF_ROLES), async (req, res) => {
  const reportId = Number(req.params.id);
  const schema = z7.object({
    status: z7.enum(["resolved", "dismissed"]),
    resolutionNotes: z7.string().max(1e3).default(""),
    hideContent: z7.boolean().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!Number.isInteger(reportId) || reportId <= 0 || !parsed.success) {
    return res.status(400).json({ error: "Invalid report moderation action" });
  }
  res.json({ report: { id: reportId, status: parsed.data.status } });
});
var reports_default = router9;

// src/server/routes/career.ts
import crypto4 from "crypto";
import fs2 from "fs";
import path3 from "path";
import { Router as Router10 } from "express";
import multer2 from "multer";
import mammoth from "mammoth";
import { z as z8 } from "zod";
var router10 = Router10();
var MAX_CV_BYTES = 10 * 1024 * 1024;
var CV_UPLOAD_DIR = path3.resolve(process.cwd(), "uploads", "cvs");
fs2.mkdirSync(CV_UPLOAD_DIR, { recursive: true });
var ALLOWED_CV_EXTENSIONS = /* @__PURE__ */ new Set([".pdf", ".docx", ".txt", ".md"]);
var ALLOWED_CV_MIMES = /* @__PURE__ */ new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "text/markdown"
]);
var cvStorage = multer2.diskStorage({
  destination: (_req, _file, cb) => {
    fs2.mkdirSync(CV_UPLOAD_DIR, { recursive: true });
    cb(null, CV_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path3.extname(file.originalname || "").toLowerCase();
    const safeExt = ALLOWED_CV_EXTENSIONS.has(ext) ? ext : ".pdf";
    cb(null, `${crypto4.randomUUID()}${safeExt}`);
  }
});
var uploadCv = multer2({
  storage: cvStorage,
  limits: { fileSize: MAX_CV_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path3.extname(file.originalname || "").toLowerCase();
    const mime = (file.mimetype || "").toLowerCase();
    if (ALLOWED_CV_EXTENSIONS.has(ext) || ALLOWED_CV_MIMES.has(mime)) {
      cb(null, true);
    } else {
      cb(new Error("Unsupported CV format. Upload PDF, DOCX, TXT, or Markdown (.md)."));
    }
  }
});
function handleCvUploadMiddleware(req, res, next) {
  uploadCv.single("file")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer2.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "CV file exceeds the 10 MB size limit." });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Unable to process uploaded CV file."
    });
  });
}
function safeRemoveCvFile(storageKey) {
  if (!storageKey) return;
  try {
    const resolved = path3.resolve(CV_UPLOAD_DIR, path3.basename(storageKey));
    if (resolved.startsWith(CV_UPLOAD_DIR + path3.sep) && fs2.existsSync(resolved)) {
      fs2.unlinkSync(resolved);
    }
  } catch {
  }
}
async function extractTextFromUploadedFile(file) {
  const ext = path3.extname(file.originalname || file.filename).toLowerCase();
  const mime = (file.mimetype || "").toLowerCase();
  const buffer = await fs2.promises.readFile(file.path);
  if (ext === ".docx" || mime.includes("wordprocessingml")) {
    const result = await mammoth.extractRawText({ buffer });
    return (result.value || "").trim();
  }
  if (ext === ".txt" || ext === ".md" || mime.startsWith("text/")) {
    return buffer.toString("utf8").trim();
  }
  return await extractTextFromPdfWithGemini(buffer);
}
router10.get("/fair-use", requireAuth, async (req, res) => {
  const fairUse = await getAiFairUseStats(req.dbUser.id);
  res.json({ fairUse });
});
router10.get("/cvs", requireAuth, async (_req, res) => {
  res.json({ cvs: [] });
});
router10.post("/cvs/extract", requireAuth, handleCvUploadMiddleware, async (req, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: "Please choose a PDF, DOCX, or TXT CV file to upload." });
  }
  const ext = path3.extname(file.originalname || file.filename).toLowerCase();
  try {
    const extractedText = await extractTextFromUploadedFile(file);
    safeRemoveCvFile(file.filename);
    if (!extractedText || extractedText.length < 15) {
      return res.status(400).json({
        error: "Could not extract readable text from this file. Please upload a text-based PDF, DOCX, or TXT CV."
      });
    }
    const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const defaultTitle = path3.basename(file.originalname || "Resume", ext).slice(0, 120) || "My CV";
    res.status(200).json({
      title: (rawTitle || defaultTitle).slice(0, 160),
      fileName: path3.basename(file.originalname || file.filename).slice(0, 240),
      mimeType: (file.mimetype || "application/octet-stream").slice(0, 120),
      fileSize: file.size,
      extractedText: extractedText.slice(0, 6e4)
    });
  } catch (error) {
    safeRemoveCvFile(file.filename);
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to process and extract text from this CV file right now."
    });
  }
});
router10.post("/cvs/upload", requireAuth, handleCvUploadMiddleware, async (req, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: "Please choose a PDF, DOCX, or TXT CV file to upload." });
  }
  const ext = path3.extname(file.originalname || file.filename).toLowerCase();
  try {
    const extractedText = await extractTextFromUploadedFile(file);
    safeRemoveCvFile(file.filename);
    if (!extractedText || extractedText.length < 15) {
      return res.status(400).json({
        error: "Could not extract readable text from this file. Please upload a text-based PDF, DOCX, or TXT CV."
      });
    }
    const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const defaultTitle = path3.basename(file.originalname || "Resume", ext).slice(0, 120) || "My CV";
    res.status(201).json({
      cv: {
        id: nextNumericId(),
        userId: req.dbUser.id,
        title: (rawTitle || defaultTitle).slice(0, 160),
        fileName: path3.basename(file.originalname || file.filename).slice(0, 240),
        mimeType: (file.mimetype || "application/octet-stream").slice(0, 120),
        fileSize: file.size,
        extractedText: extractedText.slice(0, 6e4),
        isPrimary: req.body?.isPrimary === "true",
        hasFile: false,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      }
    });
  } catch (error) {
    safeRemoveCvFile(file.filename);
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to process and extract text from this CV file right now."
    });
  }
});
router10.patch("/cvs/:id/primary", requireAuth, async (req, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: "Invalid CV ID" });
  }
  res.status(404).json({ error: "CV document not found" });
});
router10.get("/cvs/:id/download", requireAuth, async (req, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: "Invalid CV ID" });
  }
  res.status(404).json({ error: "CV document not found" });
});
router10.delete("/cvs/:id", requireAuth, async (req, res) => {
  const cvId = Number(req.params.id);
  if (!Number.isInteger(cvId) || cvId <= 0) {
    return res.status(400).json({ error: "Invalid CV ID" });
  }
  res.status(404).json({ error: "CV document not found" });
});
router10.get("/coach/overview", requireAuth, async (req, res) => {
  const fairUse = await getAiFairUseStats(req.dbUser.id);
  res.json({
    fairUse,
    cvs: [],
    analyses: [],
    documents: [],
    interviews: [],
    coachThreads: [],
    activeThreadMessages: []
  });
});
router10.post("/analyze-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    targetJobTitle: z8.string().min(1).max(200),
    jobDescription: z8.string().min(1).max(12e3),
    jobRequirements: z8.string().max(8e3).optional(),
    cvText: z8.string().max(5e4).default(""),
    candidateHeadline: z8.string().max(240).optional(),
    candidateSkills: z8.array(z8.string()).max(60).optional(),
    candidateAbout: z8.string().max(4e3).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid job match analysis request." });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "cv_job_match");
      const analysis = await analyzeCvJobMatchWithGemini(parsed.data);
      return { analysis, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to analyze CV match right now."
    });
  }
});
router10.post("/cover-letter-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    candidateName: z8.string().max(160).optional(),
    candidateHeadline: z8.string().max(240).optional(),
    candidateSkills: z8.array(z8.string()).max(60).optional(),
    cvText: z8.string().max(5e4).optional(),
    jobTitle: z8.string().min(1).max(200),
    organizationName: z8.string().min(1).max(200),
    jobDescription: z8.string().min(1).max(12e3),
    jobRequirements: z8.string().max(8e3).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid cover note request" });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "cover_letter_draft");
      const generated = await generateCoverLetterWithGemini({
        candidateName: parsed.data.candidateName || req.dbUser.fullName,
        candidateHeadline: parsed.data.candidateHeadline,
        candidateSkills: parsed.data.candidateSkills || [],
        cvText: parsed.data.cvText || "",
        jobTitle: parsed.data.jobTitle,
        organizationName: parsed.data.organizationName,
        jobDescription: parsed.data.jobDescription,
        jobRequirements: parsed.data.jobRequirements
      });
      return { coverNote: generated.coverNote, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to generate cover note right now."
    });
  }
});
router10.post("/coach-chat-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    message: z8.string().min(2).max(3e3),
    history: z8.array(z8.object({ role: z8.enum(["user", "assistant"]), text: z8.string().max(6e3) })).max(16).default([]),
    focusArea: z8.string().max(120).optional(),
    candidateName: z8.string().max(160).optional(),
    candidateHeadline: z8.string().max(240).optional(),
    candidateLocation: z8.string().max(240).optional(),
    candidateSkills: z8.array(z8.string()).max(60).optional(),
    experiencesSummary: z8.string().max(4e3).optional(),
    educationSummary: z8.string().max(3e3).optional(),
    recentMatchSummary: z8.string().max(3e3).optional(),
    recentInterviewSummary: z8.string().max(3e3).optional(),
    pendingActionSteps: z8.array(z8.string()).max(12).optional(),
    completedActionSteps: z8.array(z8.string()).max(12).optional(),
    cvText: z8.string().max(5e4).optional(),
    targetJob: z8.object({
      title: z8.string(),
      organizationName: z8.string(),
      description: z8.string(),
      requirements: z8.string()
    }).nullable().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Please enter a valid coaching question." });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "ai_job_coach");
      const coaching = await coachJobSeekerWithGemini({
        ...parsed.data,
        candidateName: parsed.data.candidateName || req.dbUser.fullName
      });
      return { ...coaching, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "AI Job Coach is temporarily unavailable."
    });
  }
});
router10.post("/interviews/start-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    targetRole: z8.string().min(2).max(160),
    experienceLevel: z8.enum(["entry", "mid", "senior", "executive"]).default("mid"),
    background: z8.string().max(12e3).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Please provide a valid target role for interview prep." });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "ai_mock_interview_start");
      const questions = await generateInterviewQuestionsWithGemini(parsed.data);
      return { questions, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to generate mock interview questions."
    });
  }
});
router10.post("/interviews/evaluate-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    targetRole: z8.string().min(1).max(160),
    experienceLevel: z8.string().min(1).max(40),
    category: z8.string().min(1).max(80),
    question: z8.string().min(1).max(1e3),
    answer: z8.string().min(5).max(5e3),
    cvText: z8.string().max(1e4).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Please provide an answer of at least 5 characters." });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "ai_mock_interview_eval");
      const feedback = await evaluateInterviewAnswerWithGemini(parsed.data);
      return { feedback, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to evaluate interview response right now."
    });
  }
});
router10.post("/interviews/followup-ai", requireAuth, async (req, res) => {
  const schema = z8.object({
    targetRole: z8.string().min(1).max(160),
    experienceLevel: z8.string().min(1).max(40),
    originalQuestion: z8.string().min(1).max(1e3),
    originalAnswer: z8.string().max(5e3).default(""),
    followUpQuestion: z8.string().min(1).max(1e3),
    followUpAnswer: z8.string().min(5).max(4e3)
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Please provide a follow-up response of at least 5 characters." });
  }
  const userId = req.dbUser.id;
  try {
    const result = await withAiConcurrencyLock(userId, async () => {
      const fairUse = await enforceAiFairUse(userId, "ai_mock_interview_followup");
      const feedback = await evaluateInterviewFollowUpWithGemini(parsed.data);
      return { feedback, fairUse };
    });
    res.json(result);
  } catch (error) {
    const errObj = error;
    res.status(errObj.status || 500).json({
      error: errObj.message || "Unable to evaluate follow-up answer right now."
    });
  }
});
router10.post("/match-job", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use /api/career/analyze-ai with Firestore context" });
});
router10.post("/cover-letter", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use /api/career/cover-letter-ai with Firestore context" });
});
router10.get("/coach/threads/:id/messages", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Coaching thread not found" });
});
router10.delete("/coach/threads/:id", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Coaching thread not found" });
});
router10.patch("/coach/messages/:messageId/steps/:stepId", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Coaching message not found" });
});
router10.post("/coach/chat", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use /api/career/coach-chat-ai with Firestore context" });
});
router10.post("/interviews", requireAuth, async (_req, res) => {
  res.status(400).json({ error: "Use /api/career/interviews/start-ai with Firestore persistence" });
});
router10.post("/interviews/:id/answer", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Practice interview session not found" });
});
router10.post("/interviews/:id/followup", requireAuth, async (_req, res) => {
  res.status(404).json({ error: "Practice interview session not found" });
});
var career_default = router10;

// server.ts
async function bootstrap() {
  const app = express();
  const httpServer = http.createServer(app);
  const isProd = process.env.NODE_ENV === "production";
  const argPortIdx = process.argv.indexOf("--port");
  const cliPort = argPortIdx !== -1 ? Number(process.argv[argPortIdx + 1]) : NaN;
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultPort = Number(process.env.DEFAULT_APP_PORT) || 3e3;
  const port = Number.isFinite(cliPort) && cliPort > 0 ? cliPort : !isProd || Number.isFinite(envPort) && envPort === nginxPort ? defaultPort : envPort || defaultPort;
  app.set("trust proxy", 1);
  const allowedOrigins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    process.env.APP_URL
  ].filter((v) => Boolean(v && v !== "MY_APP_URL"));
  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: false,
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
      referrerPolicy: { policy: "strict-origin-when-cross-origin" }
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin) || origin.endsWith(".run.app") || origin.endsWith(".aistudio.google.com")) {
          return callback(null, true);
        }
        return callback(new Error("Origin not allowed by CORS policy"));
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: "4mb" }));
  app.use(express.urlencoded({ extended: true, limit: "4mb" }));
  app.use((req, res, next) => {
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (!/\bgzip\b/i.test(acceptEncoding) || req.headers.range) {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = ((body) => {
      if (res.headersSent) return res;
      const serialized = JSON.stringify(body);
      if (!serialized || serialized.length < 1024) {
        return origJson(body);
      }
      zlib.gzip(Buffer.from(serialized, "utf8"), (err, compressed) => {
        if (err || res.headersSent) {
          return origJson(body);
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.removeHeader("Content-Length");
        res.end(compressed);
      });
      return res;
    });
    next();
  });
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1e3,
    max: 2e3,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests. Please slow down and try again." }
  });
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1e3,
    max: 45,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many authentication attempts. Please wait a few minutes and try again." }
  });
  const mfaLimiter = rateLimit({
    windowMs: 15 * 60 * 1e3,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many verification code attempts. Please wait 15 minutes before retrying." }
  });
  app.use("/api", apiLimiter);
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", service: "resumind" });
  });
  app.use("/api/auth/mfa/verify", mfaLimiter);
  app.use("/api/auth/mfa/disable", mfaLimiter);
  app.use("/api/auth", authLimiter, auth_default);
  app.use("/api/profiles", profiles_default);
  app.use("/api/network", network_default);
  app.use("/api/feed", feed_default);
  app.use("/api/jobs", jobs_default);
  app.use("/api/organizations", employers_default);
  app.use("/api/conversations", messaging_default);
  app.use("/api/notifications", notifications_default);
  app.use("/api/reports", reports_default);
  app.use("/api/career", career_default);
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found" });
  });
  app.use((err, _req, res, _next) => {
    console.error("Unhandled server error:", err);
    res.status(err.status || 500).json({
      error: err.status && err.status < 500 ? err.message : "An unexpected server error occurred"
    });
  });
  initializeSocketServer(httpServer, allowedOrigins);
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const hmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      plugins: hmrDisabled ? [
        {
          name: "disable-vite-client-ws-when-hmr-off",
          apply: "serve",
          enforce: "post",
          transform(code, id) {
            if (id.includes("vite/dist/client/client.mjs")) {
              return code.replace(
                "transport.connect(createHMRHandler(handleMessage));",
                "/* HMR WebSocket disabled via DISABLE_HMR */"
              ).replace(
                'else throw new SendBeforeConnectError("send was called before connect");',
                "else return;"
              ).replace(
                'else throw new SendBeforeConnectError("invoke was called before connect");',
                "else return undefined;"
              );
            }
            return null;
          }
        }
      ] : [],
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : true,
        ws: hmrDisabled ? false : {
          server: httpServer,
          path: "/__vite_hmr"
        },
        watch: hmrDisabled ? null : {}
      },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path4.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distPath, "index.html"));
    });
  }
  httpServer.listen(port, "0.0.0.0", () => {
    console.log(`ResuMind unified server running on http://0.0.0.0:${port}`);
  });
}
bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
