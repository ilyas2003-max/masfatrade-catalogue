/* MASFATRADE local server. Run it with start.bat (or: node server.js). No installs needed.
 *
 *   Website:  http://localhost:3000            (also reachable from phones on the same Wi-Fi)
 *   Admin:    http://localhost:3000/admin.html (works ONLY on this computer)
 *
 * Saving in admin writes data.js and the product photos straight into this folder.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const publisher = require("./publish.js");

const ROOT = __dirname;
const IMAGES = path.join(ROOT, "images");
const PORT = Number(process.env.PORT) || 3000;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif"
};
const PUBLIC_FILES = new Set(["index.html", "data.js", "draft.js"]);
const MAX_BODY = 80 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;

const isLocalRequest = req => {
  const ip = req.socket.remoteAddress || "";
  const host = (req.headers.host || "").replace(/:\d+$/, "").toLowerCase();
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip) && ["localhost", "127.0.0.1", "[::1]"].includes(host);
};

const send = (res, status, body, type = "text/plain; charset=utf-8", extra = {}) => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra });
  res.end(body);
};
const sendJSON = (res, status, obj) => send(res, status, JSON.stringify(obj), "application/json; charset=utf-8");

function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, "Not found");
    send(res, 200, buf, TYPES[path.extname(file).toLowerCase()] || "application/octet-stream");
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error("Upload too large"), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const text = (v, max = 5000) => (typeof v === "string" ? v.slice(0, max) : "");
const num = v => (v === null || v === "" || v === undefined ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);

function saveImage(dataUri, id, n) {
  const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(dataUri);
  if (!m) return null;
  const buf = Buffer.from(m[2], "base64");
  if (!buf.length || buf.length > MAX_IMAGE) return null;
  const name = `${id}-${Date.now().toString(36)}${n}.${m[1] === "jpeg" ? "jpg" : m[1]}`;
  fs.mkdirSync(IMAGES, { recursive: true });
  fs.writeFileSync(path.join(IMAGES, name), buf);
  return name;
}

function cleanData(input) {
  if (!input || !Array.isArray(input.products) || input.products.length > 500) throw Object.assign(new Error("Bad data"), { status: 400 });
  const seen = new Set();
  const products = input.products.map(p => {
    const id = text(p && p.id, 40);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id)) throw Object.assign(new Error("Bad product id"), { status: 400 });
    seen.add(id);
    const images = (Array.isArray(p.images) ? p.images : []).slice(0, 12).map((f, i) => {
      if (typeof f !== "string") return null;
      if (f.startsWith("data:")) return saveImage(f, id, i);
      return /^[\w.-]+\.(png|jpe?g|webp|gif)$/i.test(f) && fs.existsSync(path.join(IMAGES, f)) ? f : null;
    }).filter(Boolean);
    const out = {
      id, name: text(p.name, 200), brand: text(p.brand, 100), cat: text(p.cat, 100),
      price: num(p.price), mrp: num(p.mrp), desc: text(p.desc, 10000), meesho: text(p.meesho, 500), images
    };
    if (p.soon === true) out.soon = true;
    if (p.more === true) out.more = true;
    return out;
  });
  return { whatsapp: text(input.whatsapp, 20).replace(/\D/g, ""), products, savedAt: Date.now() };
}

/* Admin requests must come from this computer, from the admin page itself. */
function adminAllowed(req, res) {
  if (!isLocalRequest(req)) { sendJSON(res, 403, { error: "Admin works only on the computer running this server." }); return false; }
  const origin = req.headers.origin;
  if (req.headers["x-admin"] !== "1" || (origin && origin !== `http://${req.headers.host}`)) {
    sendJSON(res, 403, { error: "Request refused." });
    return false;
  }
  return true;
}

async function handleNetlify(req, res, action) {
  if (!adminAllowed(req, res)) return;
  try {
    if (action === "status") return sendJSON(res, 200, publisher.status());
    if (action === "disconnect") { publisher.disconnect(); return sendJSON(res, 200, publisher.status()); }
    if (action === "connect") {
      const body = JSON.parse((await readBody(req)) || "{}");
      return sendJSON(res, 200, { ok: true, ...(await publisher.connect(body.token)) });
    }
    if (action === "publish") return sendJSON(res, 200, { ok: true, ...(await publisher.publish()) });
    sendJSON(res, 404, { error: "Unknown action" });
  } catch (e) {
    sendJSON(res, e.status || 500, { error: e.status ? e.message : "Something went wrong.", code: e.code });
  }
}

/* Keep the ../website folder (the copy you upload) in step with every save. */
function mirrorToWebsite(dataFile, data) {
  const site = path.join(ROOT, "..", "website");
  if (!fs.existsSync(site)) return;
  try {
    fs.mkdirSync(path.join(site, "images"), { recursive: true });
    for (const p of data.products) for (const f of p.images) {
      const dest = path.join(site, "images", f);
      if (!fs.existsSync(dest)) fs.copyFileSync(path.join(IMAGES, f), dest);
    }
    fs.copyFileSync(dataFile, path.join(site, "data.js"));
    for (const f of ["index.html", "draft.js"]) {
      const src = path.join(ROOT, f), dest = path.join(site, f);
      if (fs.existsSync(src) && !fs.existsSync(dest)) fs.copyFileSync(src, dest);
    }
  } catch { /* the main save already succeeded */ }
}

async function handleSave(req, res) {
  if (!adminAllowed(req, res)) return;
  if (!/^application\/json/.test(req.headers["content-type"] || "")) return sendJSON(res, 403, { error: "Request refused." });
  try {
    const data = cleanData(JSON.parse(await readBody(req)));
    const file = path.join(ROOT, "data.js");
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(ROOT, "data.backup.js"));
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, "/* Product data. Edit with admin.html */\nwindow.CATALOGUE = " + JSON.stringify(data, null, 1) + ";\n");
    fs.renameSync(tmp, file);
    mirrorToWebsite(file, data);
    sendJSON(res, 200, { ok: true, data });
  } catch (e) {
    sendJSON(res, e.status || 400, { error: e.status ? e.message : "Could not read the data sent." });
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/save" && req.method === "POST") return void handleSave(req, res);
  const netlifyRoute = /^\/api\/netlify\/(status|connect|disconnect|publish)$/.exec(url.pathname);
  if (netlifyRoute && (req.method === "POST" || (req.method === "GET" && netlifyRoute[1] === "status"))) return void handleNetlify(req, res, netlifyRoute[1]);
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");

  let rel;
  try { rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html"; } catch { return send(res, 400, "Bad request"); }
  if (rel === "admin.html") return isLocalRequest(req) ? serveFile(res, path.join(ROOT, "admin.html")) : send(res, 404, "Not found");
  if (PUBLIC_FILES.has(rel)) return serveFile(res, path.join(ROOT, rel));
  if (rel.startsWith("images/")) {
    const file = path.resolve(ROOT, rel);
    if (file.startsWith(IMAGES + path.sep) && TYPES[path.extname(file).toLowerCase()]) return serveFile(res, file);
  }
  send(res, 404, "Not found");
});

server.on("error", e => {
  console.log(e.code === "EADDRINUSE" ? `\nPort ${PORT} is already in use. Close the other window running this server, or run: set PORT=3001 && node server.js` : "\n" + e.message);
  process.exit(1);
});

server.listen(PORT, "0.0.0.0", () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === "IPv4" && !i.internal).map(i => i.address);
  console.log("\n  MASFATRADE server is running\n");
  console.log(`  Your website (this computer):  http://localhost:${PORT}`);
  lan.forEach(a => console.log(`  Same Wi-Fi (phones, tablets):  http://${a}:${PORT}`));
  console.log(`  Admin (this computer only):    http://localhost:${PORT}/admin.html`);
  console.log("\n  Keep this window open. Press Ctrl+C to stop.\n");
});
