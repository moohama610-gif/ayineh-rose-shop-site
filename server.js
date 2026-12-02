"use strict";
/* Ayineh-Rose shop server. No npm packages: only Node >= 22.5 built-ins. */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const DATA = path.join(ROOT, "data");
const UPLOADS = path.join(PUBLIC, "uploads");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });

/* ------------------------------ database ------------------------------ */
const db = new DatabaseSync(path.join(DATA, "shop.db"));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY, name TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '', cat TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'bottle', color TEXT NOT NULL DEFAULT '#C2185B', price INTEGER NOT NULL, old_price INTEGER, rating REAL NOT NULL DEFAULT 4.5, reviews INTEGER NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0, tag TEXT, sold INTEGER NOT NULL DEFAULT 0, description TEXT NOT NULL DEFAULT '', specs TEXT NOT NULL DEFAULT '[]', ingredients TEXT NOT NULL DEFAULT '[]', skin TEXT NOT NULL DEFAULT '[]', image TEXT, active INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, user_id INTEGER REFERENCES users(id), name TEXT NOT NULL, phone TEXT NOT NULL, province TEXT NOT NULL, city TEXT NOT NULL, address TEXT NOT NULL, zip TEXT NOT NULL, pay TEXT NOT NULL, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, shipping INTEGER NOT NULL, total INTEGER NOT NULL, coupon TEXT, status TEXT NOT NULL DEFAULT 'new', created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS order_items(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, product_id INTEGER NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL, qty INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS coupons(code TEXT PRIMARY KEY, pct INTEGER NOT NULL, label TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS consults(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, skin TEXT, time TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'new', created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, excerpt TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', verified INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(product_id,user_id));
`);

/* Safe additive migration: older databases gain the optional brand field. */
if (!db.prepare("PRAGMA table_info(products)").all().some((c) => c.name === "brand")) db.exec("ALTER TABLE products ADD COLUMN brand TEXT NOT NULL DEFAULT ''");

const q = {
  all: (sql, ...a) => db.prepare(sql).all(...a),
  get: (sql, ...a) => db.prepare(sql).get(...a),
  run: (sql, ...a) => db.prepare(sql).run(...a),
};
function tx(fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const r = fn(); db.exec("COMMIT"); return r; }
  catch (e) { try { db.exec("ROLLBACK"); } catch (_) {} throw e; }
}

/* ------------------------------ helpers ------------------------------ */
const toEn = (s) => String(s == null ? "" : s).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
const normPhone = (s) => toEn(s).replace(/[\s\-]/g, "");
const okPhone = (s) => /^09\d{9}$/.test(s);
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);

function hashPass(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64);
  return salt.toString("hex") + ":" + h.toString("hex");
}
function checkPass(pw, stored) {
  const [s, h] = String(stored).split(":");
  if (!s || !h) return false;
  const x = crypto.scryptSync(pw, Buffer.from(s, "hex"), 64);
  const y = Buffer.from(h, "hex");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

const hits = new Map();
function limit(req, key, max, windowMs) {
  const k = key + ":" + (req.socket.remoteAddress || "");
  const now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) throw new HttpError(429, "تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کن.");
  arr.push(now); hits.set(k, arr);
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 600000)) hits.delete(k); }, 300000).unref();

/* ------------------------------ settings & seed ------------------------------ */
function getSetting(k, d) { const r = q.get("SELECT value FROM settings WHERE key=?", k); return r ? r.value : d; }
function setSetting(k, v) { q.run("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, String(v)); }
const shipCfg = () => ({ shipCost: Number(getSetting("ship_cost", 65000)), freeFrom: Number(getSetting("free_from", 1000000)) });

function seed() {
  if (!q.get("SELECT 1 x FROM settings WHERE key='ship_cost'")) { setSetting("ship_cost", 65000); setSetting("free_from", 1000000); setSetting("shop_name", "آیینه‌رز"); }
  if (!q.get("SELECT COUNT(*) n FROM products").n) {
    const file = path.join(DATA, "seed-products.json");
    if (fs.existsSync(file)) {
      const list = JSON.parse(fs.readFileSync(file, "utf8"));
      tx(() => list.forEach((p) => q.run(
        "INSERT INTO products(id,name,cat,kind,color,price,old_price,rating,reviews,stock,tag,sold,description,specs,ingredients,skin) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        p.id, p.n, p.cat, p.k, p.c, p.p, p.old || null, p.r, p.v, p.s, p.tag || null, p.sold || 0, p.d, JSON.stringify(p.sp || []), JSON.stringify(p.ing || []), JSON.stringify(p.skin || []))));
    }
  }
  if (!q.get("SELECT COUNT(*) n FROM coupons").n) q.run("INSERT INTO coupons(code,pct,label) VALUES('WELCOME10',10,'۱۰٪ تخفیف اولین خرید')");
  if (!q.get("SELECT COUNT(*) n FROM posts").n) {
    const ins = (slug, title, excerpt, body) => q.run("INSERT INTO posts(slug,title,excerpt,body) VALUES(?,?,?,?)", slug, title, excerpt, body);
    ins("skincare-order", "ترتیب درست مراقبت روزانه از پوست", "پاک‌کننده، سرم، مرطوب‌کننده و ضدآفتاب. هر کدام کجا قرار می‌گیرند؟",
      "ترتیب کلی از سبک به سنگین است.\n\nصبح: ۱) شست‌وشو با ژل ملایم ۲) سرم (مثلاً ویتامین C) ۳) مرطوب‌کننده ۴) ضدآفتاب به‌عنوان آخرین مرحله.\n\nشب: ۱) پاک‌کننده یا شست‌وشوی دوم برای برداشتن ضدآفتاب و آرایش ۲) سرم ۳) کرم مرطوب‌کننده یا ترمیم‌کننده.\n\nهر محصول فعال تازه را جدا و با فاصله چند روز شروع کن تا اگر پوستت واکنش نشان داد بدانی علتش کدام بوده است.");
    ins("sunscreen-guide", "ضدآفتاب را چقدر و چه زمانی بزنیم؟", "مقدار کافی، تمدید در طول روز و تفاوت فیلتر فیزیکی و شیمیایی.",
      "برای صورت و گردن حدود دو بند انگشت ضدآفتاب لازم است. اگر کمتر بزنی، عدد SPF روی بسته به‌طور کامل اتفاق نمی‌افتد.\n\nضدآفتاب را ۱۵ دقیقه قبل از بیرون رفتن بزن و هر دو تا سه ساعت، به‌خصوص بعد از عرق کردن یا شنا، تمدید کن.\n\nفیلترهای معدنی (اکسید روی و تیتانیوم دی‌اکسید) معمولاً برای پوست حساس مناسب‌ترند. فیلترهای شیمیایی بافت سبک‌تری دارند و جای سفیدی نمی‌گذارند.");
    ins("patch-test", "قبل از محصول تازه، تست حساسیت", "چطور در ۲۴ ساعت بفهمیم محصولی برای پوست ما مناسب است؟",
      "مقدار کمی از محصول را روی پشت گوش یا داخل ساعد بمال و ۲۴ ساعت بگذار. اگر قرمزی، خارش یا سوزش دیدی، محصول را استفاده نکن.\n\nاین آزمون جای مشورت با پزشک را نمی‌گیرد. اگر سابقه آلرژی یا بیماری پوستی داری، قبل از شروع محصول فعال مثل رتینول یا اسیدها با پزشک پوست مشورت کن.");
  }
  if (!q.get("SELECT 1 x FROM users WHERE role='admin'")) {
    const phone = normPhone(process.env.ADMIN_PHONE || "09120000000");
    let pw = process.env.ADMIN_PASSWORD;
    const generated = !pw;
    if (generated) pw = crypto.randomBytes(9).toString("base64url");
    q.run("INSERT INTO users(name,phone,pass_hash,role) VALUES(?,?,?,'admin')", "مدیر فروشگاه", phone, hashPass(pw));
    if (generated) {
      const f = path.join(DATA, "ADMIN_LOGIN.txt");
      fs.writeFileSync(f, `شماره موبایل: ${phone}\nرمز عبور: ${pw}\nبعد از اولین ورود این فایل را پاک کن و رمز را عوض کن.\n`, { mode: 0o600 });
      console.log(`\n  حساب مدیر ساخته شد. موبایل: ${phone}  رمز: ${pw}\n  (ذخیره شد در ${f})\n`);
    }
  }
}
seed();

/* ------------------------------ product mapping ------------------------------ */
const json = (s, d) => { try { return JSON.parse(s); } catch (_) { return d; } };
const pub = (r) => ({ id: r.id, n: r.name, brand: r.brand || "", cat: r.cat, k: r.kind, c: r.color, p: r.price, old: r.old_price || undefined, r: r.rating, v: r.reviews, s: r.stock, tag: r.tag || undefined, sold: r.sold, d: r.description, sp: json(r.specs, []), ing: json(r.ingredients, []), skin: json(r.skin, []), image: r.image || undefined, active: r.active, created: r.created });
const CATS = ["lip", "eye", "face", "skin", "hair", "hyg", "per"];
const KINDS = ["stick", "tube", "mascara", "palette", "pencil", "pump", "compact", "dropper", "jar", "bottle", "perfume"];
function readProduct(b, existing) {
  const int = (v, min, max, name) => { const n = Math.round(Number(toEn(v))); if (!Number.isFinite(n) || n < min || n > max) throw bad(name + " نامعتبر است."); return n; };
  const name = clean(b.n, 160); if (name.length < 3) throw bad("نام محصول را کامل بنویس.");
  const brand = clean(b.brand, 80);
  const cat = String(b.cat); if (!CATS.includes(cat)) throw bad("دسته نامعتبر است.");
  const kind = KINDS.includes(b.k) ? b.k : "bottle";
  const color = /^#[0-9a-fA-F]{6}$/.test(b.c || "") ? b.c : "#C2185B";
  const price = int(b.p, 1000, 1e9, "قیمت");
  const old = b.old === "" || b.old == null || Number(b.old) === 0 ? null : int(b.old, 1000, 1e9, "قیمت قبلی");
  const stock = int(b.s == null ? 0 : b.s, 0, 100000, "موجودی");
  const arr = (v, max) => (Array.isArray(v) ? v : []).slice(0, max);
  const sp = arr(b.sp, 12).map((x) => [clean(x[0], 40), clean(x[1], 80)]).filter((x) => x[0] && x[1]);
  const ing = arr(b.ing, 20).map((x) => clean(x, 60)).filter(Boolean);
  const skin = arr(b.skin, 4).filter((x) => ["oily", "dry", "combo", "sens"].includes(x));
  const image = b.image && /^\/uploads\/[\w.-]+\.(png|jpe?g|webp)$/.test(b.image) ? b.image : null;
  return { name, brand, cat, kind, color, price, old, stock, tag: clean(b.tag, 24) || null, description: clean(b.d, 800), specs: JSON.stringify(sp), ingredients: JSON.stringify(ing), skin: JSON.stringify(skin), image, active: b.active === 0 || b.active === false ? 0 : 1, rating: existing ? existing.rating : 4.5, reviews: existing ? existing.reviews : 0, sold: existing ? existing.sold : 0 };
}

/* ------------------------------ auth ------------------------------ */
function parseCookies(req) { const o = {}; (req.headers.cookie || "").split(";").forEach((p) => { const i = p.indexOf("="); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function currentUser(req) {
  const t = parseCookies(req).sid; if (!t) return null;
  const s = q.get("SELECT user_id, expires FROM sessions WHERE token=?", sha(t));
  if (!s) return null;
  if (s.expires < Date.now()) { q.run("DELETE FROM sessions WHERE token=?", sha(t)); return null; }
  return q.get("SELECT id,name,phone,role FROM users WHERE id=?", s.user_id) || null;
}
function startSession(res, userId) {
  const t = crypto.randomBytes(32).toString("hex");
  const days = 14;
  q.run("INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)", sha(t), userId, Date.now() + days * 864e5);
  const secure = process.env.COOKIE_SECURE === "1" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${days * 86400}${secure}`);
}
const needUser = (req) => { if (!req.user) throw new HttpError(401, "ابتدا وارد حساب شو."); return req.user; };
const needAdmin = (req) => { const u = needUser(req); if (u.role !== "admin") throw new HttpError(403, "دسترسی نداری."); return u; };

/* ------------------------------ orders ------------------------------ */
const PROVINCES = ["تهران", "البرز", "اصفهان", "فارس", "خراسان رضوی", "آذربایجان شرقی", "آذربایجان غربی", "خوزستان", "گیلان", "مازندران", "کرمان", "قم", "یزد", "هرمزگان", "کرمانشاه", "سایر استان‌ها"];
const STATUSES = ["new", "paid", "packed", "shipped", "delivered", "cancelled"];
function couponPct(code) { if (!code) return 0; const c = q.get("SELECT pct FROM coupons WHERE code=? AND active=1", String(code).toUpperCase()); return c ? c.pct : 0; }

function createOrder(req, b) {
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length || items.length > 50) throw bad("سبد خرید خالی است.");
  const c = b.customer || {};
  const name = clean(c.name, 80), phone = normPhone(c.phone), city = clean(c.city, 60), address = clean(c.address, 400), zip = toEn(c.zip).replace(/\D/g, "");
  const province = PROVINCES.includes(c.province) ? c.province : null;
  if (name.length < 3) throw bad("نام را کامل بنویس.");
  if (!okPhone(phone)) throw bad("شماره موبایل نامعتبر است.");
  if (!province) throw bad("استان نامعتبر است.");
  if (!city) throw bad("شهر را بنویس.");
  if (address.length < 10) throw bad("نشانی را دقیق‌تر بنویس.");
  if (!/^\d{10}$/.test(zip)) throw bad("کد پستی باید ۱۰ رقم باشد.");
  const pay = b.pay === "cod" ? "cod" : "online";
  return tx(() => {
    const lines = []; let subtotal = 0; const seen = new Set();
    for (const it of items) {
      const id = Number(it.id), qty = Math.floor(Number(it.qty));
      if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 20 || seen.has(id)) throw bad("اقلام سبد نامعتبر است.");
      seen.add(id);
      const p = q.get("SELECT id,name,price,stock FROM products WHERE id=? AND active=1", id);
      if (!p) throw bad("یکی از کالاها دیگر موجود نیست.");
      if (p.stock < qty) throw new HttpError(409, `موجودی «${p.name}» فقط ${p.stock} عدد است.`);
      lines.push({ p, qty }); subtotal += p.price * qty;
    }
    const pct = couponPct(b.coupon); const discount = Math.round(subtotal * pct / 100);
    const { shipCost, freeFrom } = shipCfg();
    const shipping = subtotal - discount >= freeFrom ? 0 : shipCost;
    const total = subtotal - discount + shipping;
    const code = "AR-" + crypto.randomBytes(3).toString("hex").toUpperCase() + "-" + String(Date.now()).slice(-4);
    const r = q.run("INSERT INTO orders(code,user_id,name,phone,province,city,address,zip,pay,subtotal,discount,shipping,total,coupon) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      code, req.user ? req.user.id : null, name, phone, province, city, address, zip, pay, subtotal, discount, shipping, total, pct ? String(b.coupon).toUpperCase() : null);
    for (const { p, qty } of lines) {
      q.run("INSERT INTO order_items(order_id,product_id,name,price,qty) VALUES(?,?,?,?,?)", r.lastInsertRowid, p.id, p.name, p.price, qty);
      q.run("UPDATE products SET stock=stock-?, sold=sold+? WHERE id=?", qty, qty, p.id);
    }
    return { code, subtotal, discount, shipping, total, province };
  });
}
const orderWithItems = (o) => ({ ...o, items: q.all("SELECT product_id,name,price,qty FROM order_items WHERE order_id=?", o.id) });

/* ------------------------------ routes ------------------------------ */
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn });

route("GET", "/api/health", () => ({ ok: true }));
route("GET", "/api/settings", () => ({ ...shipCfg(), name: getSetting("shop_name", "آیینه‌رز"), phone: getSetting("contact_phone", ""), address: getSetting("contact_address", ""), hours: getSetting("contact_hours", "") }));
route("GET", "/api/products", () => q.all("SELECT * FROM products WHERE active=1 ORDER BY sold DESC, id").map(pub));
route("GET", "/api/products/:id", (req, p) => { const r = q.get("SELECT * FROM products WHERE id=? AND active=1", Number(p.id)); if (!r) throw new HttpError(404, "محصول پیدا نشد."); return pub(r); });
route("GET", "/api/products/:id/reviews", (req, p) => {
  const id = Number(p.id); if (!q.get("SELECT id FROM products WHERE id=? AND active=1", id)) throw new HttpError(404, "محصول پیدا نشد.");
  const rows = q.all("SELECT r.id,r.rating,r.title,r.body,r.verified,r.created,u.name FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.product_id=? AND r.status='approved' ORDER BY r.id DESC LIMIT 100", id);
  const avg = q.get("SELECT ROUND(AVG(rating),1) avg,COUNT(*) n FROM reviews WHERE product_id=? AND status='approved'", id);
  return { average: avg.avg || 0, count: avg.n, reviews: rows };
});
route("POST", "/api/products/:id/reviews", (req, p, b) => {
  limit(req, "review", 5, 3600000); const u = needUser(req), id = Number(p.id);
  if (!q.get("SELECT id FROM products WHERE id=? AND active=1", id)) throw new HttpError(404, "محصول پیدا نشد.");
  const rating = Math.floor(Number(toEn(b.rating))), title = clean(b.title, 80), body = clean(b.body, 700);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw bad("امتیاز باید بین ۱ تا ۵ باشد.");
  if (title.length < 3 || body.length < 10) throw bad("عنوان و متن نظر را کامل‌تر بنویس.");
  const verified = q.get("SELECT 1 x FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.user_id=? AND i.product_id=? AND o.status='delivered' LIMIT 1", u.id, id) ? 1 : 0;
  try { q.run("INSERT INTO reviews(product_id,user_id,rating,title,body,verified) VALUES(?,?,?,?,?,?)", id,u.id,rating,title,body,verified); } catch (e) { if (String(e.message).includes("UNIQUE")) throw new HttpError(409,"برای این محصول قبلاً نظر ثبت کرده‌ای."); throw e; }
  return { ok:true, message:"نظر شما برای بررسی مدیر ارسال شد." };
});
route("GET", "/api/coupons/:code", (req, p) => { const c = q.get("SELECT code,pct,label FROM coupons WHERE code=? AND active=1", p.code.toUpperCase()); if (!c) throw new HttpError(404, "این کد تخفیف معتبر نیست."); return c; });
route("GET", "/api/posts", () => q.all("SELECT slug,title,excerpt,created FROM posts ORDER BY id DESC"));
route("GET", "/api/posts/:slug", (req, p) => { const r = q.get("SELECT slug,title,excerpt,body,created FROM posts WHERE slug=?", p.slug); if (!r) throw new HttpError(404, "مطلب پیدا نشد."); return r; });

route("POST", "/api/auth/register", (req, _p, body, res) => {
  limit(req, "reg", 8, 600000);
  const name = clean(body.name, 80), phone = normPhone(body.phone), pw = String(body.password || "");
  if (name.length < 3) throw bad("نام را کامل بنویس.");
  if (!okPhone(phone)) throw bad("شماره موبایل نامعتبر است.");
  if (pw.length < 8 || pw.length > 100) throw bad("رمز عبور باید حداقل ۸ نویسه باشد.");
  if (q.get("SELECT 1 x FROM users WHERE phone=?", phone)) throw new HttpError(409, "با این شماره قبلاً ثبت‌نام شده است.");
  const r = q.run("INSERT INTO users(name,phone,pass_hash) VALUES(?,?,?)", name, phone, hashPass(pw));
  startSession(res, Number(r.lastInsertRowid));
  return { id: Number(r.lastInsertRowid), name, phone, role: "user" };
});
route("POST", "/api/auth/login", (req, _p, body, res) => {
  limit(req, "login", 10, 600000);
  const phone = normPhone(body.phone), u = q.get("SELECT * FROM users WHERE phone=?", phone);
  if (!u || !checkPass(String(body.password || ""), u.pass_hash)) throw new HttpError(401, "شماره موبایل یا رمز عبور درست نیست.");
  startSession(res, u.id);
  return { id: u.id, name: u.name, phone: u.phone, role: u.role };
});
route("POST", "/api/auth/logout", (req, _p, _b, res) => {
  const t = parseCookies(req).sid; if (t) q.run("DELETE FROM sessions WHERE token=?", sha(t));
  res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"); return { ok: true };
});
route("GET", "/api/me", (req) => ({ user: req.user }));
route("POST", "/api/me/password", (req, _p, b) => {
  const u = needUser(req); const row = q.get("SELECT * FROM users WHERE id=?", u.id);
  if (!checkPass(String(b.current || ""), row.pass_hash)) throw new HttpError(400, "رمز فعلی درست نیست.");
  const n = String(b.password || ""); if (n.length < 8) throw bad("رمز جدید باید حداقل ۸ نویسه باشد.");
  q.run("UPDATE users SET pass_hash=? WHERE id=?", hashPass(n), u.id); return { ok: true };
});
route("GET", "/api/me/orders", (req) => { const u = needUser(req); return q.all("SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 100", u.id).map(orderWithItems); });

route("POST", "/api/orders", (req, _p, body) => { limit(req, "order", 10, 600000); return createOrder(req, body); });
route("GET", "/api/orders/track", (req, _p, _b, _r, url) => {
  limit(req, "track", 20, 600000);
  const code = clean(url.searchParams.get("code"), 40).toUpperCase(), phone = normPhone(url.searchParams.get("phone"));
  const o = q.get("SELECT * FROM orders WHERE code=? AND phone=?", code, phone);
  if (!o) throw new HttpError(404, "سفارشی با این کد و شماره پیدا نشد.");
  return orderWithItems(o);
});
route("POST", "/api/consult", (req, _p, b) => {
  limit(req, "consult", 5, 600000);
  const name = clean(b.name, 80), phone = normPhone(b.phone);
  if (name.length < 3) throw bad("نام را کامل بنویس.");
  if (!okPhone(phone)) throw bad("شماره موبایل نامعتبر است.");
  q.run("INSERT INTO consults(name,phone,skin,time,note) VALUES(?,?,?,?,?)", name, phone, clean(b.skin, 20), clean(b.time, 20), clean(b.note, 600));
  return { ok: true };
});
route("POST", "/api/contact", (req, _p, b) => {
  limit(req, "contact", 5, 600000);
  const name = clean(b.name, 80), phone = normPhone(b.phone), msg = clean(b.message, 1000);
  if (name.length < 3 || !okPhone(phone) || msg.length < 5) throw bad("نام، شماره موبایل و پیام را کامل بنویس.");
  q.run("INSERT INTO consults(name,phone,skin,time,note) VALUES(?,?,?,?,?)", name, phone, "پیام تماس", "", msg);
  return { ok: true };
});

/* admin */
route("GET", "/api/admin/reviews", (req) => { needAdmin(req); return q.all("SELECT r.*,p.name product_name,u.name user_name,u.phone FROM reviews r JOIN products p ON p.id=r.product_id JOIN users u ON u.id=r.user_id ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.id DESC LIMIT 500"); });
route("PUT", "/api/admin/reviews/:id", (req,p,b) => { needAdmin(req); const r=q.get("SELECT * FROM reviews WHERE id=?",Number(p.id)); if(!r) throw new HttpError(404,"نظر پیدا نشد."); const status=["approved","rejected","pending"].includes(b.status)?b.status:"pending"; tx(()=>{q.run("UPDATE reviews SET status=? WHERE id=?",status,r.id); const a=q.get("SELECT ROUND(AVG(rating),1) avg,COUNT(*) n FROM reviews WHERE product_id=? AND status='approved'",r.product_id); q.run("UPDATE products SET rating=?,reviews=? WHERE id=?",a.avg||0,a.n,r.product_id);}); return {ok:true}; });
route("GET", "/api/admin/stats", (req) => {
  needAdmin(req);
  const o = q.get("SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN status!='cancelled' THEN total END),0) rev FROM orders");
  return {
    orders: o.n, revenue: o.rev,
    newOrders: q.get("SELECT COUNT(*) n FROM orders WHERE status='new'").n,
    products: q.get("SELECT COUNT(*) n FROM products WHERE active=1").n,
    users: q.get("SELECT COUNT(*) n FROM users WHERE role='user'").n,
    newConsults: q.get("SELECT COUNT(*) n FROM consults WHERE status='new'").n,
    lowStock: q.all("SELECT id,name,stock FROM products WHERE active=1 AND stock<=5 ORDER BY stock LIMIT 10"),
  };
});
route("GET", "/api/admin/products", (req) => { needAdmin(req); return q.all("SELECT * FROM products ORDER BY id DESC").map(pub); });
route("POST", "/api/admin/products", (req, _p, b) => {
  needAdmin(req); const x = readProduct(b, null);
  const r = q.run("INSERT INTO products(name,brand,cat,kind,color,price,old_price,stock,tag,description,specs,ingredients,skin,image,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", x.name, x.brand, x.cat, x.kind, x.color, x.price, x.old, x.stock, x.tag, x.description, x.specs, x.ingredients, x.skin, x.image, x.active);
  return pub(q.get("SELECT * FROM products WHERE id=?", r.lastInsertRowid));
});
route("PUT", "/api/admin/products/:id", (req, p, b) => {
  needAdmin(req); const cur = q.get("SELECT * FROM products WHERE id=?", Number(p.id)); if (!cur) throw new HttpError(404, "محصول پیدا نشد.");
  const x = readProduct(b, cur);
  q.run("UPDATE products SET name=?,brand=?,cat=?,kind=?,color=?,price=?,old_price=?,stock=?,tag=?,description=?,specs=?,ingredients=?,skin=?,image=?,active=? WHERE id=?", x.name, x.brand, x.cat, x.kind, x.color, x.price, x.old, x.stock, x.tag, x.description, x.specs, x.ingredients, x.skin, x.image, x.active, cur.id);
  return pub(q.get("SELECT * FROM products WHERE id=?", cur.id));
});
route("DELETE", "/api/admin/products/:id", (req, p) => { needAdmin(req); q.run("UPDATE products SET active=0 WHERE id=?", Number(p.id)); return { ok: true }; });
route("POST", "/api/admin/upload", (req, _p, b) => {
  needAdmin(req);
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.dataUrl || ""));
  if (!m) throw bad("فقط عکس PNG، JPG یا WebP مجاز است.");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length > 3 * 1024 * 1024) throw bad("حجم عکس باید کمتر از ۳ مگابایت باشد.");
  const magic = { png: buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), jpeg: buf[0] === 0xff && buf[1] === 0xd8, webp: buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP" };
  if (!magic[m[1]]) throw bad("فایل با فرمت اعلام‌شده نمی‌خواند.");
  const file = crypto.randomBytes(10).toString("hex") + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
  fs.writeFileSync(path.join(UPLOADS, file), buf);
  return { path: "/uploads/" + file };
});
route("GET", "/api/admin/orders", (req, _p, _b, _r, url) => {
  needAdmin(req); const st = url.searchParams.get("status");
  const rows = st && STATUSES.includes(st) ? q.all("SELECT * FROM orders WHERE status=? ORDER BY id DESC LIMIT 300", st) : q.all("SELECT * FROM orders ORDER BY id DESC LIMIT 300");
  return rows.map(orderWithItems);
});
route("PUT", "/api/admin/orders/:id", (req, p, b) => {
  needAdmin(req); if (!STATUSES.includes(b.status)) throw bad("وضعیت نامعتبر است.");
  return tx(() => {
    const o = q.get("SELECT * FROM orders WHERE id=?", Number(p.id)); if (!o) throw new HttpError(404, "سفارش پیدا نشد.");
    if (o.status !== "cancelled" && b.status === "cancelled") q.all("SELECT product_id,qty FROM order_items WHERE order_id=?", o.id).forEach((i) => q.run("UPDATE products SET stock=stock+?, sold=MAX(sold-?,0) WHERE id=?", i.qty, i.qty, i.product_id));
    if (o.status === "cancelled" && b.status !== "cancelled") throw bad("سفارش لغوشده را نمی‌شود دوباره فعال کرد.");
    q.run("UPDATE orders SET status=? WHERE id=?", b.status, o.id); return { ok: true };
  });
});
route("GET", "/api/admin/consults", (req) => { needAdmin(req); return q.all("SELECT * FROM consults ORDER BY id DESC LIMIT 300"); });
route("PUT", "/api/admin/consults/:id", (req, p, b) => { needAdmin(req); q.run("UPDATE consults SET status=? WHERE id=?", b.status === "done" ? "done" : "new", Number(p.id)); return { ok: true }; });
route("GET", "/api/admin/coupons", (req) => { needAdmin(req); return q.all("SELECT * FROM coupons ORDER BY code"); });
route("POST", "/api/admin/coupons", (req, _p, b) => {
  needAdmin(req); const code = clean(b.code, 24).toUpperCase(), pct = Math.round(Number(toEn(b.pct)));
  if (!/^[A-Z0-9_-]{3,24}$/.test(code)) throw bad("کد فقط شامل حروف انگلیسی، عدد، خط تیره و حداقل ۳ نویسه باشد.");
  if (!(pct >= 1 && pct <= 90)) throw bad("درصد تخفیف باید بین ۱ تا ۹۰ باشد.");
  q.run("INSERT INTO coupons(code,pct,label) VALUES(?,?,?) ON CONFLICT(code) DO UPDATE SET pct=excluded.pct,label=excluded.label,active=1", code, pct, clean(b.label, 60) || `${pct}٪ تخفیف`);
  return { ok: true };
});
route("DELETE", "/api/admin/coupons/:code", (req, p) => { needAdmin(req); q.run("DELETE FROM coupons WHERE code=?", p.code.toUpperCase()); return { ok: true }; });
route("PUT", "/api/admin/settings", (req, _p, b) => {
  needAdmin(req); const s = Math.round(Number(toEn(b.shipCost))), f = Math.round(Number(toEn(b.freeFrom)));
  if (!(s >= 0 && f >= 0)) throw bad("مبلغ نامعتبر است.");
  setSetting("ship_cost", s); setSetting("free_from", f); if (b.name) setSetting("shop_name", clean(b.name, 40));
  setSetting("contact_phone", clean(b.phone, 40)); setSetting("contact_address", clean(b.address, 300)); setSetting("contact_hours", clean(b.hours, 80)); return { ok: true };
});

/* ------------------------------ http ------------------------------ */
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8" };
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
function baseHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", CSP); res.setHeader("X-Frame-Options", "DENY");
}
function send(res, status, obj) { const s = JSON.stringify(obj); res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(s); }
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > maxBytes) { reject(new HttpError(413, "حجم درخواست زیاد است.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { if (!chunks.length) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch (_) { reject(bad("داده نامعتبر است.")); } });
    req.on("error", reject);
  });
}
const PAGES = { "/": "index.html", "/product": "product.html", "/account": "account.html", "/about": "about.html", "/contact": "contact.html", "/blog": "blog.html", "/post": "post.html", "/terms": "terms.html", "/admin": "admin.html" };
function serveStatic(req, res, pathname) {
  let rel = PAGES[pathname] || decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { baseHeaders(res); res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" }); return res.end("<meta charset=utf-8><body dir=rtl style='font:16px Tahoma;padding:40px'>صفحه پیدا نشد. <a href='/'>بازگشت به فروشگاه</a>"); }
    const ext = path.extname(file).toLowerCase();
    baseHeaders(res);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Content-Length": st.size, "Cache-Control": rel.startsWith("uploads/") ? "public, max-age=604800" : "no-cache" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, url.pathname);
    }
    baseHeaders(res);
    const method = req.method;
    if (method !== "GET" && req.headers["x-requested-with"] !== "ayr") throw new HttpError(403, "درخواست نامعتبر است.");
    req.user = currentUser(req);
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(url.pathname); if (!m) continue;
      const body = method === "GET" || method === "DELETE" ? {} : await readBody(req, url.pathname === "/api/admin/upload" ? 5 * 1024 * 1024 : 100 * 1024);
      const params = {}; for (const k in (m.groups || {})) params[k] = decodeURIComponent(m.groups[k]);
      return send(res, 200, r.fn(req, params, body, res, url));
    }
    throw new HttpError(404, "پیدا نشد.");
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : "خطای داخلی سرور." });
  }
});
server.listen(PORT, () => console.log(`فروشگاه روی http://localhost:${PORT} اجرا شد`));
