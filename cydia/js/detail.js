/* 发布页（depiction）：Cydia pinstripe 风格 */
(function () {
  var NB = window.NEBULA;

  var panel = document.getElementById("panel");
  var lightbox = document.getElementById("lightbox");
  var lightboxImg = document.getElementById("lightboxImg");

  var CYDIA_ICON = "./CydiaIcon.png";
  var MENES_ICON = "./static/vendor/menes/icon/";

  function getQueryId() {
    try {
      return new URLSearchParams(window.location.search).get("id") || "";
    } catch (err) {
      return "";
    }
  }

  /* 转义后把空行分段、单换行转成 <br> */
  function formatText(text) {
    return String(text || "").trim().split(/\n{2,}/).map(function (block) {
      return "<p>" + NB.esc(block).replace(/\n/g, "<br>") + "</p>";
    }).join("");
  }

  function fieldsetLink(opts) {
    return (
      "<fieldset" + (opts.cls ? ' class="' + opts.cls + '"' : "") + ">" +
      '<a href="' + NB.esc(opts.href) + '"' + (opts.id ? ' id="' + opts.id + '"' : "") +
      (opts.attrs ? " " + opts.attrs : "") + ">" +
      (opts.icon ? '<img class="icon" src="' + NB.esc(opts.icon) + '" alt="">' : "") +
      "<div><div><label><p>" + opts.title + "</p></label>" +
      (opts.detail ? '<label class="detail"><p>' + NB.esc(opts.detail) + "</p></label>" : "") +
      "</div></div></a></fieldset>"
    );
  }

  function emptyPanel(title, text, backLabel) {
    panel.innerHTML =
      "<block><p><strong>" + NB.esc(title) + "</strong></p><p>" + NB.esc(text) + "</p></block>" +
      (backLabel
        ? fieldsetLink({ href: "./", title: NB.esc(backLabel) })
        : "");
  }

  function render(pkg, repo) {
    var meta = repo.repo || {};
    var versions = (pkg.versions || []).slice().reverse();
    var latest = versions[0] || {
      version: pkg.version,
      size: pkg.size,
      filename: "",
      date: pkg.updated
    };
    var shots = pkg.screenshots || [];
    var icon = NB.asset(pkg.icon) || CYDIA_ICON;
    var shareLink = meta.addToCydia || ("cydia://url/https://cydia.saurik.com/api/share#?source=" + encodeURIComponent(meta.url || ""));
    var sheetIcon = NB.asset(meta.icon) || CYDIA_ICON;
    var html = "";

    /* 1) View in Cydia */
    html +=
      '<fieldset id="cydialink"><a href="' + NB.esc(shareLink + "&package=" + encodeURIComponent(pkg.id)) + '" target="_blank">' +
      '<img class="icon" src="' + MENES_ICON + 'cydia.png" alt="">' +
      '<div><div><label><p>View in Cydia<sup><small>™</small></sup></p></label></div></div></a></fieldset>';

    /* 2) 头部：图标、名称、版本 */
    html +=
      '<div id="header">' +
      '<img class="icon" src="' + NB.esc(icon) + '" alt="" style="width: 64px; height: 64px; vertical-align: top;" ' +
      'onerror="this.onerror=null;this.src=\'' + CYDIA_ICON + '\'">' +
      '<div id="content"><p id="name">' + NB.esc(pkg.name) + "</p>" +
      '<p id="latest">' + NB.esc(latest.version) + "</p>" +
      '<div id="extra"><p></p></div></div></div>';

    /* 3) 下载最新版 */
    if (latest.filename) {
      html +=
        '<fieldset><a href="./' + NB.esc(latest.filename) + '" id="downloadlink" target="_blank" ' +
        'data-download="' + NB.esc(pkg.id) + '" data-version="' + NB.esc(latest.version) + '">' +
        '<img class="icon" src="' + MENES_ICON + 'packages.png" alt="">' +
        '<div><div><label><p>Download</p></label>' +
        '<label class="detail"><p>' + NB.esc(NB.fmtSize(latest.size)) + "</p></label></div></div></a></fieldset>";
    }

    /* 4) 基本信息块 */
    html +=
      "<block>" +
      "<p>Version <strong>" + NB.esc(latest.version) + "</strong> | Downloads <strong>" + NB.esc(NB.fmtNum(pkg.downloads)) + "</strong></p>" +
      "<p>Last Updated <strong>" + NB.esc(NB.fmtDate(pkg.updated)) + "</strong></p>" +
      "<hr />" +
      "<p>" + NB.esc(pkg.summary || "暂无简介") + "</p>" +
      "</block>";

    /* 5) 截图（扩展） */
    if (shots.length) {
      html +=
        '<label class="source"><p>Screenshots</p></label>' +
        '<fieldset><div class="pkg-shots">' +
        shots.map(function (src) {
          var full = NB.asset(src);
          return '<button class="pkg-shot" type="button" data-full="' + NB.esc(full) + '" aria-label="查看截图">' +
            '<img src="' + NB.esc(full) + '" alt="' + NB.esc(pkg.name) + ' 截图" loading="lazy"></button>';
        }).join("") +
        "</div></fieldset>";
    }

    /* 6) 软件介绍 */
    if (pkg.description && pkg.description !== pkg.summary) {
      html +=
        '<label class="source"><p>Description</p></label>' +
        '<fieldset><div class="pkg-intro">' + formatText(pkg.description) + "</div></fieldset>";
    }

    /* 7) 更新日志 */
    if (pkg.changelog) {
      html +=
        '<label class="source"><p>Changelog</p></label>' +
        '<fieldset><div class="pkg-intro">' + formatText(pkg.changelog) + "</div></fieldset>";
    }

    /* 8) 依赖 */
    var depends = String(pkg.depends || "")
      .split(",")
      .map(function (s) { return s.trim(); })
      .filter(Boolean);
    if (depends.length) {
      html +=
        '<label class="source"><p>Dependencies</p></label>' +
        '<fieldset><div class="pkg-deps">' +
        depends.map(function (d) { return '<span class="dep-tag">' + NB.esc(d) + "</span>"; }).join("") +
        "</div></fieldset>";
    }

    /* 9) 版本历史（扩展） */
    if (versions.length > 1) {
      html += '<label class="source"><p>Version History</p></label><fieldset class="versions">';
      versions.forEach(function (v, idx) {
        html +=
          '<a href="./' + NB.esc(v.filename) + '" target="_blank" data-download="' + NB.esc(pkg.id) +
          '" data-version="' + NB.esc(v.version) + '">' +
          "<div><div><label><p>v" + NB.esc(v.version) +
          (idx === 0 ? '<span class="ver-tag">Latest</span>' : "") + "</p></label>" +
          '<label class="detail"><p>' + NB.esc(NB.fmtSize(v.size)) + " · " + NB.esc(NB.fmtDate(v.date)) + "</p></label>" +
          "</div></div></a>";
      });
      html += "</fieldset>";
    }

    /* 10) 源信息 */
    html +=
      '<label class="source"><p>Source Info</p></label>' +
      '<fieldset class="source">' +
      '<a href="./">' +
      '<img class="icon" src="' + NB.esc(sheetIcon) + '" alt="" onerror="this.onerror=null;this.src=\'' + CYDIA_ICON + '\'">' +
      "<div><div><label><p>" + NB.esc(meta.name || "软件源") + "</p></label></div></div></a>" +
      '<div class="source-description"><p>' + NB.esc(meta.description || "") + "</p></div>" +
      "</fieldset>";

    /* 11) 页脚 */
    html +=
      '<div id="footer">' +
      "<p>" + NB.esc(pkg.id) + "</p>" +
      "<p>" + NB.esc(meta.name || "软件源") + " | " + NB.esc(pkg.sectionName || pkg.section || "Tweaks") + "</p>" +
      "</div>";

    panel.innerHTML = html;
  }

  /* 截图灯箱 */
  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.removeAttribute("src");
  }

  panel.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest(".pkg-shot") : null;
    if (!btn) return;
    lightboxImg.src = btn.getAttribute("data-full");
    lightbox.hidden = false;
  });
  lightbox.addEventListener("click", closeLightbox);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !lightbox.hidden) closeLightbox();
  });

  var id = getQueryId();
  if (!id) {
    emptyPanel("未找到软件", "链接缺少软件包名（id 参数）。", "返回软件列表");
    return;
  }

  NB.loadRepo().then(function (repo) {
    var meta = repo.repo || {};
    NB.applyMeta(meta);
    document.title = meta.name ? "View Package - " + meta.name : "View Package";
    var pkg = null;
    for (var i = 0; i < repo.packages.length; i++) {
      if (repo.packages[i].id === id) { pkg = repo.packages[i]; break; }
    }
    if (!pkg || pkg.visible === false) {
      document.title = "未找到软件 · " + (meta.name || "软件源");
      emptyPanel("未找到软件", "它可能已经下架，或者链接有误。", "返回软件列表");
      return;
    }
    document.title = pkg.name + " · " + (meta.name || "软件源");
    render(pkg, repo);
  }).catch(function (err) {
    emptyPanel("无法读取仓库数据", "请确认 docs/repo.json 已生成，并通过 HTTP(S) 访问。错误：" + err.message, "返回软件列表");
  });
})();
