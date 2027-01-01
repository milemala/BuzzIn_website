"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Only read a private, single-owner local credential. Never include its value
// or the raw exception in errors, diagnostics, API responses or git assets.
function readPrivateAdminPass(envKey) {
  const suffix = envKey === "prod" ? "PROD" : "TEST";
  const base = process.platform === "linux" && process.getuid?.() === 0
    ? "/etc/zup-review" : path.join(os.homedir(), ".config", "zup-review");
  const source = process.env["BUZZ_ADMIN_PASS_FILE_" + suffix]
    || path.join(base, "buzz-pass-" + envKey);
  let fd;
  try {
    const dir = fs.lstatSync(path.dirname(source));
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077)) return "";
    fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o077)
        || st.nlink !== 1 || st.size <= 0 || st.size > 4096) return "";
    return fs.readFileSync(fd, "utf8").trim();
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}


/** Buzz 后台环境：测试 / 正式 */
const BUZZ_ENVS = {
  test: {
    key: "test",
    label: "测试",
    base: "https://test-go-api.nowmap.cn",
    adminUser: "admin",
    adminPass: "",
    defaultPublishUserId: "604590505",
    danger: false,
  },
  prod: {
    key: "prod",
    label: "正式",
    base: "https://zup.nowmap.cn",
    adminUser: "admin",
    adminPass: "",
    defaultPublishUserId: "604590505",
    danger: true,
  },
};

const VALID_ENV_KEYS = new Set(Object.keys(BUZZ_ENVS));

function normalizeBuzzEnv(value) {
  const key = String(value || "test").trim().toLowerCase();
  return VALID_ENV_KEYS.has(key) ? key : "test";
}

function envVarNames(envKey) {
  const prefix = envKey === "prod" ? "PROD" : "TEST";
  return {
    base: `BUZZ_API_BASE_${prefix}`,
    token: `BUZZ_TOKEN_${prefix}`,
    user: `BUZZ_ADMIN_USER_${prefix}`,
    pass: `BUZZ_ADMIN_PASS_${prefix}`,
    publishUserId: `BUZZ_PUBLISH_USER_ID_${prefix}`,
  };
}

function getBuzzEnvConfig(envKey) {
  const key = normalizeBuzzEnv(envKey);
  const def = BUZZ_ENVS[key];
  const names = envVarNames(key);
  const legacy = key === "test";
  return {
    ...def,
    key,
    base: String(
      process.env[names.base]
      || (legacy ? process.env.BUZZ_API_BASE : "")
      || def.base,
    ).trim().replace(/\/$/, ""),
    token: String(
      process.env[names.token]
      || (legacy ? process.env.BUZZ_TOKEN : "")
      || "",
    ).trim(),
    adminUser: String(
      process.env[names.user]
      || (legacy ? process.env.BUZZ_ADMIN_USER : "")
      || def.adminUser,
    ).trim(),
    adminPass: String(
      process.env[names.pass]
      || (legacy ? process.env.BUZZ_ADMIN_PASS : "")
      || readPrivateAdminPass(key),
    ).trim(),
    defaultPublishUserId: String(
      process.env[names.publishUserId]
      || def.defaultPublishUserId,
    ).trim(),
  };
}

function listBuzzEnvsPublic() {
  return Object.keys(BUZZ_ENVS).map((key) => {
    const cfg = getBuzzEnvConfig(key);
    return {
      key,
      label: BUZZ_ENVS[key].label,
      base: cfg.base,
      danger: BUZZ_ENVS[key].danger,
      configured: Boolean(cfg.token || (cfg.adminUser && cfg.adminPass)),
      default_publish_user_id: cfg.defaultPublishUserId,
    };
  });
}

function createBuzzClientOptions(envKey) {
  const cfg = getBuzzEnvConfig(envKey);
  return {
    base: cfg.base,
    token: cfg.token,
    user: cfg.adminUser,
    pass: cfg.adminPass,
    buzz_env: cfg.key,
  };
}

function resolvePublishUserId(envKey, storedValue, fallbackValue) {
  const stored = String(storedValue || "").trim();
  if (stored) return stored;
  const fallback = String(fallbackValue || "").trim();
  if (fallback) return fallback;
  return getBuzzEnvConfig(envKey).defaultPublishUserId;
}

module.exports = {
  BUZZ_ENVS,
  VALID_ENV_KEYS,
  createBuzzClientOptions,
  getBuzzEnvConfig,
  listBuzzEnvsPublic,
  normalizeBuzzEnv,
  resolvePublishUserId,
};
