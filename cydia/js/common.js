/* Nebula Repo 前端公共工具（Cydia 源站） */
(function () {
  var NB = (window.NEBULA = window.NEBULA || {});

  NB.esc = function (value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  NB.fmtNum = function (num) {
    var n = Number(num || 0);
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    if (n >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    return n.toLocaleString("zh-CN");
  };

  NB.fmtSize = function (bytes) {
    var n = Number(bytes || 0);
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + " MB";
    return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
  };

  NB.fmtDate = function (value) {
    var s = String(value || "").slice(0, 10);
    return s || "—";
  };

  NB.hue = function (text) {
    var h = 2166136261;
    var s = String(text || "nebula");
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h) % 360;
  };

  NB.pkgHue = function (pkg) {
    if (pkg && typeof pkg.hue === "number" && !isNaN(pkg.hue)) {
      return ((pkg.hue % 360) + 360) % 360;
    }
    return NB.hue((pkg && (pkg.id || pkg.name)) || "nebula");
  };

  NB.asset = function (path) {
    if (!path) return "";
    if (/^https?:\/\//i.test(path) || /^data:/i.test(path)) return path;
    return "./" + String(path).replace(/^\.?\//, "");
  };

  /* 带渐变兜底的图标：图片加载失败时露出底色渐变 */
  NB.iconHtml = function (pkg, extraClass) {
    var hue = NB.pkgHue(pkg);
    var img = pkg && pkg.icon
      ? '<img src="' + NB.esc(NB.asset(pkg.icon)) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">'
      : "";
    return '<span class="app-icon ' + (extraClass || "") + '" style="--h:' + hue + '">' + img + "</span>";
  };

  /* 优先读 repo.json；file:// 直接打开时退回内嵌的 repo-data.js */
  NB.loadRepo = function () {
    var fallback = window.__REPO_DATA__ || null;
    return fetch("./repo.json", { cache: "no-cache" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .catch(function (err) {
        if (fallback) return fallback;
        throw err;
      });
  };

  /* 应用仓库主题色与基础 meta */
  NB.applyMeta = function (meta) {
    meta = meta || {};
    var tint = meta.tint || "#14ffb1";
    document.documentElement.style.setProperty("--accent", tint);
    var theme = document.querySelector('meta[name="theme-color"]');
    if (theme) theme.setAttribute("content", tint);
    var desc = document.querySelector('meta[name="description"]');
    if (desc && meta.description) desc.setAttribute("content", meta.description);
  };

  NB.copy = function (text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        ta.remove();
      }
    });
  };

  /* ---------------- 下载统计上报 ---------------- */
  NB.reportDownload = function (pkgId, version) {
    var endpoint = String(NB.statsEndpoint || "").replace(/\/+$/, "");
    if (!endpoint || !pkgId) return;
    var payload = JSON.stringify({ id: pkgId, version: version || "" });
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([payload], { type: "application/json" });
        if (navigator.sendBeacon(endpoint + "/stats/hit", blob)) return;
      }
    } catch (err) { /* 继续走 fetch */ }
    fetch(endpoint + "/stats/hit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
      mode: "cors"
    }).catch(function () { /* 统计失败不影响下载 */ });
  };

  /* 事件委托：下载上报、复制到剪贴板 */
  function flashLabel(el, text) {
    if (!el.getAttribute("data-label")) el.setAttribute("data-label", el.textContent);
    el.textContent = text;
    el.setAttribute("data-state", "done");
    clearTimeout(el._nbTimer);
    el._nbTimer = setTimeout(function () {
      el.textContent = el.getAttribute("data-label");
      el.removeAttribute("data-state");
    }, 1600);
  }

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;

    var dl = target.closest("a[data-download]");
    if (dl) {
      NB.reportDownload(dl.getAttribute("data-download"), dl.getAttribute("data-version"));
    }

    var cp = target.closest("[data-copy]");
    if (cp) {
      event.preventDefault();
      NB.copy(cp.getAttribute("data-copy"))
        .then(function () { flashLabel(cp, "已复制"); })
        .catch(function () { flashLabel(cp, "复制失败"); });
    }
  });
})();
