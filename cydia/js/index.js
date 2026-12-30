/* 首页：源信息、统计、精选、搜索、分类、排序、软件列表 */
(function () {
  var NB = window.NEBULA;

  var $ = function (id) { return document.getElementById(id); };
  var catalog = $("catalog");
  var state = { repo: null, query: "", section: "all", sort: "default" };

  function sectionName(id) {
    var sections = (state.repo && state.repo.sections) || [];
    for (var i = 0; i < sections.length; i++) {
      if (sections[i].id === id) return sections[i].name;
    }
    return id;
  }

  function renderHeader(repo) {
    var meta = repo.repo || {};
    document.title = meta.name || "软件源";
    NB.applyMeta(meta);
    $("repoName").textContent = meta.name || "软件源";
    $("repoDesc").textContent = meta.description || "";
    var icon = $("repoIcon");
    if (meta.icon) {
      icon.onerror = function () {
        icon.onerror = null;
        icon.src = "./CydiaIcon.png";
      };
      icon.src = NB.asset(meta.icon);
    }
    $("btnCydia").href = meta.addToCydia || "#";
    $("repoUrl").textContent = meta.url || "";
    $("btnCopy").setAttribute("data-copy", meta.url || "");
    $("statPkgs").textContent = NB.fmtNum(meta.packageCount);
    $("statDownloads").textContent = NB.fmtNum(meta.totalDownloads);
    $("statUpdated").textContent = meta.updated ? NB.fmtDate(meta.updated) : "—";
    $("footerName").textContent = meta.name || "";
    $("footerYear").textContent = String(new Date().getFullYear());
  }

  function renderFeatured(repo) {
    var items = repo.packages.filter(function (p) { return p.featured && p.visible !== false; });
    if (!items.length) {
      $("featuredSection").hidden = true;
      return;
    }
    $("featuredSection").hidden = false;
    $("featuredList").innerHTML = items.map(function (p) {
      return (
        '<a class="apt-item apt-link" href="./detail.html?id=' + encodeURIComponent(p.id) + '">' +
        '<span class="apt-item-title">' + NB.esc(p.name) + " " + NB.esc(p.version) + "</span>" +
        '<span class="apt-item-desc">' + NB.esc(p.summary || "暂无简介") + "</span></a>"
      );
    }).join("");
  }

  function renderChips(repo) {
    var sections = repo.sections || [];
    var total = repo.packages.filter(function (p) { return p.visible !== false; }).length;
    var html = '<button class="chip active" type="button" role="tab" aria-selected="true" data-section="all">全部<span class="count">' + total + "</span></button>";
    sections.forEach(function (s) {
      html +=
        '<button class="chip" type="button" role="tab" aria-selected="false" data-section="' + NB.esc(s.id) + '">' +
        NB.esc(s.name) + '<span class="count">' + s.count + "</span></button>";
    });
    $("chips").innerHTML = html;
  }

  function pkgCardHtml(p) {
    var meta = [
      NB.esc(p.sectionName || p.section),
      NB.esc(NB.fmtSize(p.size)),
      NB.esc(NB.fmtNum(p.downloads)) + " 次下载"
    ].join(" · ");
    return (
      '<a class="apt-item apt-link apt-pkg" href="./detail.html?id=' + encodeURIComponent(p.id) + '">' +
      '<span class="apt-pkg-head">' + NB.iconHtml(p, "apt-pkg-icon") +
      '<span class="apt-pkg-main">' +
      '<span class="apt-item-title">' + NB.esc(p.name) + '<span class="apt-pkg-ver">v' + NB.esc(p.version) + "</span></span>" +
      '<span class="apt-pkg-meta">' + meta + "</span>" +
      "</span></span>" +
      '<span class="apt-item-desc">' + NB.esc(p.summary || "暂无简介") + "</span></a>"
    );
  }

  function filteredPackages() {
    var repo = state.repo;
    var tokens = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return repo.packages.filter(function (p) {
      if (p.visible === false) return false;
      if (state.section !== "all" && p.section !== state.section) return false;
      if (!tokens.length) return true;
      var haystack = [p.name, p.id, p.summary, p.description, p.author, (p.tags || []).join(" ")].join(" ").toLowerCase();
      return tokens.every(function (t) { return haystack.indexOf(t) !== -1; });
    });
  }

  function sortedPackages(list) {
    var arr = list.slice();
    if (state.sort === "downloads") {
      arr.sort(function (a, b) { return (b.downloads || 0) - (a.downloads || 0); });
    } else if (state.sort === "updated") {
      arr.sort(function (a, b) { return String(b.updated || "").localeCompare(String(a.updated || "")); });
    } else if (state.sort === "name") {
      arr.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), "en", { sensitivity: "base" }); });
    } else {
      arr.sort(function (a, b) { return String(a.id).localeCompare(String(b.id)); });
    }
    return arr;
  }

  function resetFilters() {
    state.query = "";
    state.section = "all";
    $("searchInput").value = "";
    $("clearSearch").hidden = true;
    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (chip) {
      var on = chip.getAttribute("data-section") === "all";
      chip.classList.toggle("active", on);
      chip.setAttribute("aria-selected", on ? "true" : "false");
    });
    renderCatalog();
  }

  function renderCatalog() {
    if (!state.repo) return;
    var all = state.repo.packages.filter(function (p) { return p.visible !== false; });
    var list = sortedPackages(filteredPackages());
    $("catalogTitle").textContent = state.section === "all" ? "All Packages" : sectionName(state.section);
    $("resultCount").textContent = list.length === all.length
      ? "共 " + all.length + " 个"
      : "找到 " + list.length + " 个";

    if (!list.length) {
      catalog.innerHTML =
        '<div class="apt-empty"><b>' + (all.length ? "没有找到匹配的软件" : "还没有发布软件") + "</b>" +
        (all.length ? "换个关键词或分类试试" : "上传 DEB 后即可在这里展示") +
        (all.length ? '<div><button class="apt-empty-btn" id="btnResetFilters" type="button">清除筛选</button></div>' : "") +
        "</div>";
      return;
    }
    catalog.innerHTML = list.map(pkgCardHtml).join("");
  }

  function bindToolbar() {
    var input = $("searchInput");
    var timer = null;
    input.addEventListener("input", function () {
      $("clearSearch").hidden = !input.value;
      clearTimeout(timer);
      timer = setTimeout(function () {
        state.query = input.value;
        renderCatalog();
      }, 110);
    });
    $("clearSearch").addEventListener("click", function () {
      input.value = "";
      state.query = "";
      $("clearSearch").hidden = true;
      input.focus();
      renderCatalog();
    });
    $("sortSelect").addEventListener("change", function () {
      state.sort = $("sortSelect").value;
      renderCatalog();
    });
    $("chips").addEventListener("click", function (event) {
      var chip = event.target.closest(".chip");
      if (!chip) return;
      state.section = chip.getAttribute("data-section");
      Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (c) {
        var on = c === chip;
        c.classList.toggle("active", on);
        c.setAttribute("aria-selected", on ? "true" : "false");
      });
      renderCatalog();
    });
    catalog.addEventListener("click", function (event) {
      if (event.target.closest("#btnResetFilters")) {
        resetFilters();
      } else if (event.target.closest("#btnReload")) {
        window.location.reload();
      }
    });
  }

  function showError(message) {
    $("repoName").textContent = "加载失败";
    $("repoDesc").textContent = "无法读取仓库数据";
    $("btnCydia").style.display = "none";
    $("btnCopy").style.display = "none";
    $("statPkgs").textContent = "—";
    $("statDownloads").textContent = "—";
    $("statUpdated").textContent = "—";
    catalog.innerHTML =
      '<div class="apt-error"><b>无法读取仓库数据</b>' + NB.esc(message) +
      '<div><button class="apt-empty-btn" id="btnReload" type="button">重新加载</button></div></div>';
  }

  function renderAll() {
    var repo = state.repo;
    renderHeader(repo);
    renderFeatured(repo);
    renderChips(repo);
    bindToolbar();
    renderCatalog();
  }

  NB.loadRepo().then(function (repo) {
    if (!repo || !repo.repo || !Array.isArray(repo.packages)) throw new Error("数据格式不正确");
    state.repo = repo;
    renderAll();
  }).catch(function (err) {
    showError("请确认已执行构建并生成 docs/repo.json，且通过 HTTP(S) 访问本页面。错误信息：" + err.message);
  });
})();
