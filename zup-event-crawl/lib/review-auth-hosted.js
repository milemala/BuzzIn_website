"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { isLoopbackAddress, safeNextPath } = require("./review-auth");

const COOKIE = "__Host-zup_review_session";
const DAY = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY;
const tokenShape = /^[a-f0-9]{64}$/;

/** Only valid on this named HTTPS origin. No shared Domain or localStorage/token URL. */
function createHostedReviewAuth({ origin, password, directory, clock = Date.now }) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || !password) {
    throw new Error("Hosted review requires a fixed HTTPS origin and existing password");
  }

  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  const local = fs.lstatSync(directory);
  if (!local.isDirectory() || local.uid !== process.getuid() || (local.mode & 0o077)) {
    throw new Error("Hosted review session directory must be private");
  }
  const store = path.join(directory, "sessions.db");
  const fd = fs.openSync(store, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.nlink !== 1) {
      throw new Error("Hosted review session store must be a private regular file");
    }
  } finally { fs.closeSync(fd); }

  const db = new DatabaseSync(store);
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
  `);
  const add = db.prepare("INSERT INTO sessions (digest,expires) VALUES (?,?)");
  const valid = db.prepare("SELECT 1 AS valid FROM sessions WHERE digest=? AND expires>?");
  const remove = db.prepare("DELETE FROM sessions WHERE digest=?");
  const purge = db.prepare("DELETE FROM sessions WHERE expires<=?");

  // Password changes revoke previous sessions, but neither the raw password nor raw token
  // is stored here. Including the origin revokes the previous origin if it ever changes.
  const digest = token => crypto.createHmac("sha256", password)
    .update("zup-review-session-v1\0").update(origin).update("\0").update(token).digest("hex");

  const cookie = (token, seconds) =>
    `${COOKIE}=${token}; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=${seconds}`;
  const read = header => {
    const matches = String(header || "").split(";").map(part=>part.trim()).filter(part=>part.startsWith(COOKIE+"="));
    return matches.length === 1 && tokenShape.test(matches[0].slice(COOKIE.length+1))
      ? matches[0].slice(COOKIE.length+1) : "";
  };

  return {
    origin,
    mode(req) {
      const peer = req.socket.remoteAddress;
      const h = req.headers;
      const host = String(h.host || "").toLowerCase();
      if (isLoopbackAddress(peer) && host === url.host && h["x-forwarded-proto"] === "https") {
        // Nginx overwrites X-Real-IP with its actual peer; forwarded headers from a
        // direct public connection are categorically ignored.
        const ip = net.isIP(h["x-real-ip"]) ? h["x-real-ip"] : peer;
        return { https: true, internal: false, ip };
      }
      const directLocal = isLoopbackAddress(peer)
        && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host)
        && h["x-forwarded-proto"] === undefined && h["x-real-ip"] === undefined
        && h["x-forwarded-for"] === undefined && h.forwarded === undefined;
      return { https: false, internal: directLocal, ip: peer };
    },
    // Never forward a query string entered on the old insecure address. In particular,
    // an old form/client cannot send its credentials onward with a redirect.
    upgradePath(rawPath) {
      const p = safeNextPath(String(rawPath || "").split("?")[0]);
      return origin + p;
    },
    acceptsLogin(req) { return req.headers.origin === origin; },
    create() {
      const token = crypto.randomBytes(32).toString("hex");
      const now = clock();
      purge.run(now);
      add.run(digest(token), now + SESSION_MS);
      return cookie(token, SESSION_MS / 1000);
    },
    valid(header) {
      const token = read(header);
      return token !== "" && !!valid.get(digest(token), clock());
    },
    clear(header) {
      const token = read(header);
      if (token) remove.run(digest(token));
      return cookie("", 0);
    },
    close() { db.close(); },
  };
}

module.exports = { createHostedReviewAuth };
