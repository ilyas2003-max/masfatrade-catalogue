/* Publishes this folder's website files to your Netlify site (used by server.js).
 *
 * Your Netlify access token is saved only on this computer, in netlify.json next to this file.
 * It is sent only to api.netlify.com and is never served to browsers.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = __dirname;
const API = process.env.NETLIFY_API || "https://api.netlify.com";
const CONFIG = path.join(ROOT, "netlify.json");
const DEFAULT_SITE = "masfatradein.netlify.app";
const IMAGE_TYPES = /\.(png|jpe?g|webp|gif)$/i;

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch { return {}; }
}
function writeConfig(cfg) {
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 1), { mode: 0o600 });
}

async function netlify(token, method, route, { json, raw } = {}) {
  let res;
  try {
    res = await fetch(API + route, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...(raw ? { "Content-Type": "application/octet-stream" } : {})
      },
      body: raw || (json ? JSON.stringify(json) : undefined)
    });
  } catch {
    throw fail(502, "Could not reach Netlify. Check your internet connection.");
  }
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401) throw fail(401, "Netlify did not accept that token. Create a new one and try again.", "bad-token");
    if (res.status === 404) throw fail(404, "Netlify could not find that site. Check the site address.");
    throw fail(502, "Netlify refused the request (" + res.status + ").");
  }
  return data;
}

function collectFiles() {
  const files = new Map();
  const add = (urlPath, file) => {
    if (!fs.existsSync(file)) return;
    const buf = fs.readFileSync(file);
    files.set(urlPath, { buf, sha: crypto.createHash("sha1").update(buf).digest("hex") });
  };
  for (const name of ["index.html", "data.js", "draft.js"]) add("/" + name, path.join(ROOT, name));
  const dir = path.join(ROOT, "images");
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) if (IMAGE_TYPES.test(name)) add("/images/" + name, path.join(dir, name));
  }
  if (!files.has("/index.html")) throw fail(500, "index.html is missing from the folder.");
  return files;
}

function status() {
  const cfg = readConfig();
  return { connected: Boolean(cfg.token), site: cfg.site || DEFAULT_SITE };
}

async function connect(token) {
  token = typeof token === "string" ? token.trim() : "";
  if (!/^[\w.~-]{20,300}$/.test(token)) throw fail(400, "That does not look like a Netlify access token.");
  const site = readConfig().site || DEFAULT_SITE;
  const info = await netlify(token, "GET", "/api/v1/sites/" + encodeURIComponent(site));
  writeConfig({ token, site });
  return { site, name: info.name || site };
}

function disconnect() {
  const cfg = readConfig();
  delete cfg.token;
  writeConfig(cfg);
}

async function publish() {
  const cfg = readConfig();
  if (!cfg.token) throw fail(409, "Connect your Netlify account first.", "no-token");
  const site = cfg.site || DEFAULT_SITE;
  const files = collectFiles();
  const manifest = Object.fromEntries([...files].map(([p, f]) => [p, f.sha]));
  const deploy = await netlify(cfg.token, "POST", "/api/v1/sites/" + encodeURIComponent(site) + "/deploys", { json: { files: manifest } });
  const required = new Set(deploy.required || []);
  let uploaded = 0;
  for (const [p, f] of files) {
    if (!required.has(f.sha)) continue;
    const route = "/api/v1/deploys/" + deploy.id + "/files" + p.split("/").map(encodeURIComponent).join("/");
    await netlify(cfg.token, "PUT", route, { raw: f.buf });
    uploaded++;
  }
  let state = deploy.state;
  for (let i = 0; i < 45 && state !== "ready"; i++) {
    if (state === "error") throw fail(502, "Netlify could not finish the update.");
    await new Promise(r => setTimeout(r, 2000));
    state = (await netlify(cfg.token, "GET", "/api/v1/deploys/" + deploy.id)).state;
  }
  if (state !== "ready") throw fail(504, "Netlify is still working. Check your site in a minute.");
  return { url: "https://" + site, files: files.size, uploaded };
}

module.exports = { status, connect, disconnect, publish };
