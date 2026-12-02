/* Shared helpers for every page: API client, formatting, toast, header/footer shell. */
(function (w) {
  "use strict";
  var d = document;
  w.$ = function (s, r) { return (r || d).querySelector(s); };
  w.$$ = function (s, r) { return Array.prototype.slice.call((r || d).querySelectorAll(s)); };
  w.fa = function (n) { return Number(n).toLocaleString("fa-IR"); };
  w.money = function (n) { return w.fa(Math.round(n)) + " تومان"; };
  w.toEn = function (s) {
    return String(s).replace(/[۰-۹]/g, function (c) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(c); }).replace(/[٠-٩]/g, function (c) { return "٠١٢٣٤٥٦٧٨٩".indexOf(c); });
  };
  w.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };
  w.store = function (k, v) {
    try {
      if (v === undefined) { var r = localStorage.getItem(k); return r ? JSON.parse(r) : null; }
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  };
  w.api = function (url, opt) {
    opt = opt || {};
    var h = { "X-Requested-With": "ayr" };
    if (opt.body) h["Content-Type"] = "application/json";
    return fetch(url, { method: opt.method || "GET", headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined, credentials: "same-origin" })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) { var e = new Error(data.error || "خطا در ارتباط با سرور"); e.status = r.status; throw e; }
          return data;
        });
      });
  };
  w.toast = function (t) {
    var el = $("#toast");
    if (!el) { el = d.createElement("div"); el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status"); d.body.appendChild(el); }
    el.textContent = t; el.classList.add("on");
    clearTimeout(w.toast._t); w.toast._t = setTimeout(function () { el.classList.remove("on"); }, 2400);
  };
  w.STATUS_FA = { new: "در انتظار پرداخت / بررسی", paid: "پرداخت‌شده", packed: "در حال بسته‌بندی", shipped: "ارسال‌شده", delivered: "تحویل داده شد", cancelled: "لغو شده" };
  w.CAT_FA = { lip: "آرایش لب", eye: "آرایش چشم و ابرو", face: "آرایش صورت", skin: "مراقبت از پوست", hair: "مراقبت از مو", hyg: "بهداشت شخصی", per: "عطر و ادکلن" };

  /* theme */
  var th = w.store("ayr.theme");
  if (th === "light" || th === "dark") d.documentElement.setAttribute("data-theme", th);

  w.cartCount = function () {
    var c = w.store("ayr.cart") || {}, n = 0;
    Object.keys(c).forEach(function (k) { n += Number(c[k]) || 0; });
    return n;
  };

  /* header + footer for inner pages */
  w.shell = function (active) {
    var links = [["/", "فروشگاه", "shop"], ["/blog", "وبلاگ", "blog"], ["/about", "درباره ما", "about"], ["/contact", "تماس با ما", "contact"], ["/account", "حساب من", "account"]];
    var n = w.cartCount();
    var head = d.createElement("header");
    head.className = "site";
    head.innerHTML =
      '<div class="wrap hrow">' +
      '<a class="logo" href="/" aria-label="آیینه‌رز"><svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="14" rx="10" ry="12" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M16 26v4M11 30h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M16 7c-3 2-3 7 0 9 3-2 3-7 0-9z" fill="var(--accent)"/></svg>آیینه‌رز</a>' +
      '<span style="flex:1"></span>' +
      '<button class="iconbtn" id="theme" type="button" aria-label="تغییر پوسته"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg></button>' +
      '<a class="iconbtn" href="/#cart" aria-label="سبد خرید"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h13l-1.5 9H8L6 3H3"/><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/></svg>' + (n ? '<span class="badge num">' + w.fa(n) + "</span>" : "") + "</a>" +
      "</div>" +
      '<nav class="rail" aria-label="صفحه‌ها"><div class="wrap">' + links.map(function (l) { return '<a href="' + l[0] + '" aria-current="' + (l[2] === active) + '">' + l[1] + "</a>"; }).join("") + "</div></nav>";
    d.body.insertBefore(head, d.body.firstChild);
    var foot = d.createElement("footer");
    foot.className = "site";
    foot.innerHTML = '<div class="wrap"><span>© آیینه‌رز، فروشگاه لوازم آرایشی و بهداشتی</span><span><a href="/terms">قوانین و حریم خصوصی</a> · <a href="/about">درباره ما</a> · <a href="/contact">تماس</a></span></div>';
    d.body.appendChild(foot);
    $("#theme").addEventListener("click", function () {
      var cur = d.documentElement.getAttribute("data-theme");
      var dark = cur ? cur === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
      var nx = dark ? "light" : "dark";
      d.documentElement.setAttribute("data-theme", nx); w.store("ayr.theme", nx);
    });
  };
})(window);
