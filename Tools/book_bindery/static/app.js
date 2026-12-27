(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    loadSample: $('loadSample'),
    basePill: $('basePill'),
    baseText: $('baseText'),

    fTitle: $('fTitle'),
    fAuthor: $('fAuthor'),
    fDisplay: $('fDisplay'),
    fBundle: $('fBundle'),
    fVersion: $('fVersion'),
    fAccent: $('fAccent'),
    fAccentHex: $('fAccentHex'),
    fCopyright: $('fCopyright'),
    fUuid: $('fUuid'),
    fUrlScheme: $('fUrlScheme'),

    coverZone: $('coverZone'),
    coverInput: $('coverInput'),
    coverPreview: $('coverPreview'),
    coverThumb: $('coverThumb'),
    coverName: $('coverName'),
    coverMeta: $('coverMeta'),
    coverClear: $('coverClear'),

    iconZone: $('iconZone'),
    iconInput: $('iconInput'),
    iconFilled: $('iconFilled'),
    iconThumb: $('iconThumb'),
    iconName: $('iconName'),
    iconMeta: $('iconMeta'),
    iconClear: $('iconClear'),

    logoZone: $('logoZone'),
    logoInput: $('logoInput'),
    logoFilled: $('logoFilled'),
    logoThumb: $('logoThumb'),
    logoName: $('logoName'),
    logoMeta: $('logoMeta'),
    logoClear: $('logoClear'),

    chaptersZone: $('chaptersZone'),
    chaptersInput: $('chaptersInput'),
    chapterNote: $('chapterNote'),
    chapterList: $('chapterList'),

    imagesBtn: $('imagesBtn'),
    imagesInput: $('imagesInput'),
    imageList: $('imageList'),

    stage: $('stage'),
    pvCover: $('pvCover'),
    pvIcon: $('pvIcon'),
    pvNews: $('pvNews'),
    pvNote: $('pvNote'),

    buildBtn: $('buildBtn'),
    buildBtnText: $('buildBtnText'),
    progress: $('progress'),
    progressBar: $('progressBar'),
    progressText: $('progressText'),
    errorBox: $('errorBox'),
    result: $('result'),
    resultName: $('resultName'),
    resultMeta: $('resultMeta'),
    resultLog: $('resultLog'),
    logDetails: $('logDetails'),
    downloadBtn: $('downloadBtn'),

    toast: $('toast'),
  };

  const state = {
    cover: null,
    coverUrl: '',
    icon: null,
    iconUrl: '',
    logo: null,
    logoUrl: '',
    chapters: [],
    images: [],
  };

  const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  let baseReady = false;
  let building = false;
  let epubInfo = null;
  let epubSeq = 0;
  let epubTitleAuto = false;
  let epubAuthorAuto = false;

  // ------------------------------------------------------------------ 工具
  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  function imageDims(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function uniqueFile(files, file) {
    return !files.some(
      (f) => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
    );
  }

  // ------------------------------------------------------------------ 拖拽上传
  function setupDrop(zone, input, onFiles, opts = {}) {
    let depth = 0;

    zone.addEventListener('click', (e) => {
      if (e.target.closest('.clear-btn')) return;
      input.click();
    });
    zone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        input.click();
      }
    });
    zone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      depth++;
      zone.classList.add('is-over');
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) zone.classList.remove('is-over');
    });
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      zone.classList.remove('is-over');
      const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
      if (files.length) onFiles(files);
    });
    input.addEventListener('change', () => {
      const files = [...input.files];
      input.value = '';
      if (files.length) onFiles(files);
    });
  }

  // ------------------------------------------------------------------ 封面 / 图标 / Logo
  async function applyCover(file) {
    if (!file || !/^image\//.test(file.type || '') && !/\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name)) {
      toast('封面需要是图片文件（jpg / png / webp）');
      return;
    }
    if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
    state.cover = file;
    state.coverUrl = URL.createObjectURL(file);

    els.coverThumb.src = state.coverUrl;
    els.coverName.textContent = file.name;
    els.coverMeta.textContent = fmtSize(file.size);
    els.coverPreview.hidden = false;
    els.coverZone.querySelector('.drop-placeholder').hidden = true;

    const dims = await imageDims(state.coverUrl);
    if (dims) {
      const low = dims.w < 640 || dims.h < 1136;
      els.coverMeta.textContent =
        `${dims.w} × ${dims.h} px · ${fmtSize(file.size)}` + (low ? ' · 偏小，建议 ≥ 1200×1800' : ' · 尺寸合适');
    }
    schedulePreview();
  }

  function clearCover(e) {
    if (e) e.stopPropagation();
    if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
    state.cover = null;
    state.coverUrl = '';
    els.coverThumb.removeAttribute('src');
    els.coverPreview.hidden = true;
    els.coverZone.querySelector('.drop-placeholder').hidden = false;
    schedulePreview();
  }

  const smallRefs = {
    icon: { filled: els.iconFilled, thumb: els.iconThumb, name: els.iconName, meta: els.iconMeta, zone: els.iconZone },
    logo: { filled: els.logoFilled, thumb: els.logoThumb, name: els.logoName, meta: els.logoMeta, zone: els.logoZone },
  };

  async function applySmall(kind, file) {
    if (!file || (!/^image\//.test(file.type || '') && !/\.(jpe?g|png|webp|gif)$/i.test(file.name))) {
      toast(kind === 'icon' ? '图标需要是图片文件' : 'Logo 需要是图片文件');
      return;
    }
    const ref = smallRefs[kind];
    const urlKey = kind + 'Url';
    if (state[urlKey]) URL.revokeObjectURL(state[urlKey]);
    state[kind] = file;
    state[urlKey] = URL.createObjectURL(file);
    ref.thumb.src = state[urlKey];
    ref.name.textContent = file.name;
    ref.meta.textContent = fmtSize(file.size);
    ref.filled.hidden = false;
    ref.zone.querySelector('.mini-empty').hidden = true;

    const dims = await imageDims(state[urlKey]);
    if (dims) {
      let extra = '';
      if (kind === 'icon' && (dims.w !== dims.h)) extra = ' · 将居中裁成正方形';
      else if (kind === 'icon' && dims.w < 512) extra = ' · 建议 1024×1024';
      ref.meta.textContent = `${dims.w} × ${dims.h} px · ${fmtSize(file.size)}${extra}`;
    }
    schedulePreview();
  }

  function clearSmall(kind, e) {
    if (e) e.stopPropagation();
    const ref = smallRefs[kind];
    const urlKey = kind + 'Url';
    if (state[urlKey]) URL.revokeObjectURL(state[urlKey]);
    state[kind] = null;
    state[urlKey] = '';
    ref.thumb.removeAttribute('src');
    ref.filled.hidden = true;
    ref.zone.querySelector('.mini-empty').hidden = false;
    schedulePreview();
  }

  // ------------------------------------------------------------------ 章节与插图
  const CHAPTER_EXT = /\.(md|txt|markdown|xhtml|ncx|epub)$/i;
  const EPUB_RE = /\.epub$/i;

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    );
  }

  function cancelEpubInfo() {
    epubSeq++;
    epubInfo = null;
  }

  async function loadEpubInfo(file) {
    const seq = ++epubSeq;
    epubInfo = { name: file.name, size: file.size, loading: true };
    renderChapters();
    try {
      const fd = new FormData();
      fd.append('epub', file, file.name);
      const res = await fetch('/api/epub_info', { method: 'POST', body: fd });
      let data = null;
      try {
        data = await res.json();
      } catch (_) {}
      if (seq !== epubSeq) return;
      if (!res.ok) throw new Error((data && data.error) || 'EPUB 读取失败');

      const filled = [];
      const curTitle = els.fTitle.value.trim();
      if (data.title && (epubTitleAuto || !curTitle || curTitle === '我的新书')) {
        els.fTitle.value = data.title;
        els.fDisplay.placeholder = data.title;
        epubTitleAuto = true;
        filled.push('书名');
      }
      const curAuthor = els.fAuthor.value.trim();
      if (data.author && (epubAuthorAuto || !curAuthor || curAuthor === '作者名')) {
        els.fAuthor.value = data.author;
        epubAuthorAuto = true;
        filled.push('作者');
      }
      if (data.cover && !state.cover) {
        try {
          const blob = await (await fetch(data.cover)).blob();
          if (seq !== epubSeq) return;
          if (!state.cover) {
            await applyCover(new File([blob], 'epub-cover.jpg', { type: 'image/jpeg' }));
            filled.push('封面');
          }
        } catch (_) {}
      }
      if (seq !== epubSeq) return;
      epubInfo = { ...data, name: file.name, size: file.size };
      renderChapters();
      if (filled.length) schedulePreview();
      const extra = data.warnings && data.warnings.length ? `（${data.warnings.length} 条图片提示）` : '';
      toast(`已读取 EPUB：${data.chapters} 章${filled.length ? '，自动填入' + filled.join(' / ') : ''}${extra}`);
    } catch (err) {
      if (seq !== epubSeq) return;
      epubInfo = { name: file.name, size: file.size, error: err.message || 'EPUB 读取失败' };
      renderChapters();
      toast('EPUB 读取失败：' + (err.message || '请检查文件'));
    }
  }

  function addChapters(files) {
    const epubs = files.filter((f) => EPUB_RE.test(f.name));
    if (epubs.length) {
      const ignored = files.length - 1;
      if (state.cover && state.cover.name === 'epub-cover.jpg') clearCover();
      state.chapters = [epubs[0]];
      renderChapters();
      if (ignored > 0) toast('EPUB 需单独导入：已忽略同时加入的其他章节文件');
      loadEpubInfo(epubs[0]);
      return;
    }

    if (state.chapters.some((f) => EPUB_RE.test(f.name))) {
      toast('已导入 EPUB：如需改用 Markdown / XHTML 章节，请先移除 EPUB');
      return;
    }

    let added = 0;
    let skipped = 0;
    files.forEach((file) => {
      if (!CHAPTER_EXT.test(file.name)) {
        skipped++;
        return;
      }
      if (uniqueFile(state.chapters, file)) {
        state.chapters.push(file);
        added++;
      }
    });
    renderChapters();
    if (skipped) toast(`已忽略 ${skipped} 个不支持的文件（支持 .md / .txt / .xhtml / .epub）`);
    else if (added) toast(`已加入 ${added} 个章节文件，共 ${state.chapters.length} 章`);
  }

  function renderChapters() {
    state.chapters.sort((a, b) => collator.compare(a.name, b.name));
    els.chapterList.innerHTML = '';
    state.chapters.forEach((file, i) => {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const li = document.createElement('li');

      const idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = String(i + 1).padStart(2, '0');

      const name = document.createElement('span');
      name.className = 'fname';
      name.textContent = file.name;

      const tag = document.createElement('span');
      tag.className = 'ftag' + (ext === 'xhtml' ? ' xhtml' : ext === 'epub' ? ' epub' : '');
      tag.textContent = ext.toUpperCase();

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'remove-btn';
      rm.title = '移除';
      rm.setAttribute('aria-label', '移除 ' + file.name);
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        state.chapters.splice(i, 1);
        if (EPUB_RE.test(file.name)) cancelEpubInfo();
        renderChapters();
      });

      li.append(idx, name, tag, rm);
      els.chapterList.appendChild(li);
    });

    const n = state.chapters.length;
    els.chapterNote.hidden = n === 0;
    if (!n) return;

    const epubFile = state.chapters.find((f) => EPUB_RE.test(f.name));
    if (epubFile) {
      els.chapterNote.className = 'list-note mode-epub';
      const info = epubInfo && epubInfo.name === epubFile.name && epubInfo.size === epubFile.size
        ? epubInfo : null;
      if (info && info.error) {
        els.chapterNote.innerHTML =
          `<strong>EPUB 读取失败</strong>：${escapeHtml(info.error)}。请更换文件，或改用 .md / .txt / .xhtml。`;
      } else if (info && !info.loading) {
        const bits = [`按书脊与目录拆为 <strong>${info.chapters}</strong> 章`];
        if (info.images) bits.push(`提取 <strong>${info.images}</strong> 张插图`);
        els.chapterNote.innerHTML =
          `<strong>EPUB 整本导入</strong>：${bits.join('，')}。未填写的书名、作者、封面会从 EPUB 自动补上（可修改）；EPUB 不能与其他章节文件混用。`;
      } else {
        els.chapterNote.innerHTML =
          '<strong>EPUB 整本导入</strong>：正在读取书籍信息…（按书脊与目录拆章，自动提取内嵌图片与封面）';
      }
      return;
    }

    const hasXhtml = state.chapters.some((f) => /\.xhtml$/i.test(f.name));
    const hasNcx = state.chapters.some((f) => /\.ncx$/i.test(f.name));
    els.chapterNote.className = 'list-note' + (hasXhtml ? ' mode-xhtml' : '');
    if (hasXhtml) {
      els.chapterNote.innerHTML = hasNcx
        ? '<strong>XHTML 高级模式</strong>：直接使用上传的 .xhtml 原稿，并按 toc.ncx 的顺序与标题生成目录。'
        : '<strong>XHTML 高级模式</strong>：直接使用上传的 .xhtml 原稿（未提供 toc.ncx，将按文件名排序、从页面里取标题）。';
    } else {
      els.chapterNote.innerHTML =
        `已选 <strong>${n}</strong> 个章节文件，将按文件名顺序排版并自动生成目录。`;
    }
  }

  function addImages(files) {
    let added = 0;
    files.forEach((file) => {
      if (!/^image\//.test(file.type || '') && !/\.(jpe?g|png|webp|gif)$/i.test(file.name)) return;
      if (uniqueFile(state.images, file)) {
        state.images.push(file);
        added++;
      }
    });
    renderImages();
    if (added) toast(`已加入 ${added} 张插图`);
  }

  function renderImages() {
    els.imageList.innerHTML = '';
    state.images.forEach((file, i) => {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = file.name;
      label.title = file.name;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'chip-x';
      x.setAttribute('aria-label', '移除 ' + file.name);
      x.textContent = '×';
      x.addEventListener('click', () => {
        state.images.splice(i, 1);
        renderImages();
      });
      li.append(label, x);
      els.imageList.appendChild(li);
    });
  }

  // ------------------------------------------------------------------ 实时预览
  let previewTimer = null;
  let previewSeq = 0;

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 260);
  }

  function previewFormData() {
    const fd = new FormData();
    fd.append('title', els.fTitle.value.trim() || '你的新书');
    fd.append('author', els.fAuthor.value.trim());
    fd.append('accent', /^#[0-9a-fA-F]{6}$/.test(els.fAccentHex.value.trim()) ? els.fAccentHex.value.trim() : '#3498DB');
    if (state.cover) fd.append('cover', state.cover, state.cover.name);
    if (state.icon) fd.append('icon', state.icon, state.icon.name);
    if (state.logo) fd.append('logo', state.logo, state.logo.name);
    return fd;
  }

  async function updatePreview() {
    const seq = ++previewSeq;
    els.stage.classList.add('is-loading');
    try {
      const res = await fetch('/api/preview', { method: 'POST', body: previewFormData() });
      const data = await res.json();
      if (seq !== previewSeq) return;
      if (!res.ok) throw new Error(data.error || '预览失败');
      if (data.cover) els.pvCover.src = data.cover;
      if (data.icon) els.pvIcon.src = data.icon;
      if (data.newsstand) els.pvNews.src = data.newsstand;
      els.pvNote.textContent = data.note || '预览随填写内容实时更新';
    } catch (err) {
      if (seq === previewSeq) els.pvNote.textContent = '预览暂不可用：' + (err.message || '网络异常');
    } finally {
      if (seq === previewSeq) els.stage.classList.remove('is-loading');
    }
  }

  // ------------------------------------------------------------------ 颜色联动
  function setAccent(hex) {
    const h = /^#[0-9a-fA-F]{6}$/.test((hex || '').trim()) ? hex.trim().toUpperCase() : '#3498DB';
    els.fAccent.value = h;
    els.fAccentHex.value = h;
  }

  els.fAccent.addEventListener('input', () => {
    els.fAccentHex.value = els.fAccent.value.toUpperCase();
    schedulePreview();
  });
  els.fAccentHex.addEventListener('input', () => {
    const v = els.fAccentHex.value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) {
      els.fAccent.value = v;
      schedulePreview();
    }
  });

  document.querySelectorAll('[data-preview]').forEach((el) => {
    el.addEventListener('input', schedulePreview);
    el.addEventListener('change', schedulePreview);
  });

  els.fTitle.addEventListener('input', () => {
    epubTitleAuto = false;
    els.fDisplay.placeholder = els.fTitle.value.trim() || '默认与书名相同';
  });
  els.fAuthor.addEventListener('input', () => {
    epubAuthorAuto = false;
  });

  // ------------------------------------------------------------------ 示例素材
  async function fetchAsFile(url, name, type) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('示例素材缺失：' + name);
    const blob = await res.blob();
    return new File([blob], name, { type });
  }

  async function loadSample() {
    const btn = els.loadSample;
    if (btn.disabled) return;
    btn.disabled = true;
    cancelEpubInfo();
    const oldText = btn.textContent;
    btn.textContent = '载入中…';
    try {
      const cfg = await (await fetch('/static/sample/book.json')).json();
      els.fTitle.value = cfg.title || '我的新书';
      els.fAuthor.value = cfg.author || '';
      epubTitleAuto = false;
      epubAuthorAuto = false;
      els.fDisplay.value = cfg.display_name || '';
      els.fBundle.value = cfg.bundle_id || 'com.example.mybook';
      els.fVersion.value = cfg.version || '1.0';
      setAccent(cfg.accent || '#3498DB');
      els.fCopyright.value = cfg.copyright || '';
      els.fUuid.value = '';
      els.fUrlScheme.value = '';
      els.fDisplay.placeholder = els.fTitle.value.trim() || '默认与书名相同';

      clearSmall('logo');
      await applyCover(await fetchAsFile('/static/sample/cover.jpg', 'cover.jpg', 'image/jpeg'));
      await applySmall('icon', await fetchAsFile('/static/sample/icon.png', 'icon.png', 'image/png'));

      const chNames = ['01_前言.md', '02_第一章.md', '03_第二章.md'];
      const chs = [];
      for (const n of chNames) {
        chs.push(await fetchAsFile('/static/sample/chapters/' + encodeURIComponent(n), n, 'text/markdown'));
      }
      state.chapters = chs;
      renderChapters();

      state.images = [await fetchAsFile('/static/sample/images/sample.jpg', 'sample.jpg', 'image/jpeg')];
      renderImages();

      schedulePreview();
      toast('已载入示例素材，可直接点击「生成新书 IPA」');
    } catch (err) {
      toast('载入示例失败：' + (err.message || '未知错误'));
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  }

  // ------------------------------------------------------------------ 底包状态
  async function loadStatus() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      if (data.ok) {
        baseReady = true;
        els.basePill.classList.add('ok');
        els.baseText.textContent = data.web_base
          ? `专用底包就绪 · 1.7 版加固 · ${data.size_mb} MB`
          : `底包就绪 · 旧版 1.7 · ${data.size_mb} MB`;
      } else {
        baseReady = false;
        els.basePill.classList.remove('ok');
        els.basePill.classList.add('err');
        els.baseText.textContent = data.message || '缺少 1.7 底包';
        els.buildBtn.disabled = true;
      }
    } catch (err) {
      baseReady = false;
      els.basePill.classList.remove('ok');
      els.basePill.classList.add('err');
      els.baseText.textContent = '无法连接本地服务';
      els.buildBtn.disabled = true;
    }
  }

  // ------------------------------------------------------------------ 生成
  const STEPS = [
    '正在校验 1.7 底包与二进制补丁…',
    '正在排版章节与目录…',
    '正在用新密钥加密章节…',
    '正在重绘封面、图标与刊物封面…',
    '正在装订打包 IPA…',
  ];

  function hideFeedback() {
    els.errorBox.hidden = true;
    els.errorBox.textContent = '';
    els.result.hidden = true;
  }

  function showError(msg) {
    els.errorBox.textContent = msg;
    els.errorBox.hidden = false;
    els.errorBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function showResult(data) {
    els.resultName.textContent = data.filename;
    const meta = [];
    if (data.pages) meta.push(`${data.pages} 页`);
    if (data.size_mb) meta.push(`${data.size_mb} MB`);
    if (data.bundle_id) meta.push(data.bundle_id);
    els.resultMeta.textContent = meta.join(' · ');
    els.downloadBtn.href = data.url;
    els.downloadBtn.setAttribute('download', data.filename);
    els.resultLog.textContent = (data.log || []).join('\n');
    els.logDetails.open = false;
    els.result.hidden = false;
    els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function buildBook() {
    if (building) return;
    hideFeedback();

    const epubFile = state.chapters.find((f) => EPUB_RE.test(f.name));
    if (epubFile && epubInfo && epubInfo.error && epubInfo.name === epubFile.name) {
      showError('EPUB 读取失败：' + epubInfo.error);
      return;
    }

    const title = els.fTitle.value.trim();
    if (!title) {
      showError('请先填写书名。');
      els.fTitle.focus();
      return;
    }
    const bundle = els.fBundle.value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(bundle)) {
      showError('应用包名不合法：应类似 com.example.mybook（只含字母、数字、点和连字符）。');
      els.fBundle.focus();
      return;
    }
    if (!state.chapters.length) {
      showError('请至少上传一个章节文件（.md / .txt / .xhtml），或拖入一个 .epub 整本导入。');
      els.chaptersZone.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!baseReady) {
      showError('服务器上没有找到 1.7 版底包 IPA，暂时无法生成。');
      return;
    }

    building = true;
    els.buildBtn.disabled = true;
    els.buildBtnText.textContent = '正在排印…';
    els.progress.hidden = false;
    els.progressBar.style.width = '6%';
    let stepIdx = 0;
    els.progressText.textContent = STEPS[0];
    const timer = setInterval(() => {
      stepIdx = Math.min(stepIdx + 1, STEPS.length - 1);
      els.progressText.textContent = STEPS[stepIdx];
      els.progressBar.style.width = Math.min(90, 12 + stepIdx * 19) + '%';
    }, 1100);

    try {
      const fd = new FormData();
      fd.append('title', title);
      fd.append('author', els.fAuthor.value.trim());
      fd.append('display_name', els.fDisplay.value.trim());
      fd.append('bundle_id', bundle);
      fd.append('version', els.fVersion.value.trim() || '1.0');
      fd.append('accent', els.fAccentHex.value.trim());
        fd.append('copyright', els.fCopyright.value.trim());
      fd.append('uuid', els.fUuid.value.trim());
      fd.append('url_scheme', els.fUrlScheme.value.trim());
      if (state.cover) fd.append('cover', state.cover, state.cover.name);
      if (state.icon) fd.append('icon', state.icon, state.icon.name);
      if (state.logo) fd.append('logo', state.logo, state.logo.name);
      state.chapters.forEach((f) => fd.append('chapters', f, f.name));
      state.images.forEach((f) => fd.append('images', f, f.name));

      const res = await fetch('/api/build', { method: 'POST', body: fd });
      let data = null;
      try {
        data = await res.json();
      } catch (_) {
        throw new Error('服务器返回异常，请重试或查看终端日志');
      }
      if (!res.ok) throw new Error(data.error || '生成失败，请检查素材后重试');

      els.progressBar.style.width = '100%';
      els.progressText.textContent = '装订完成';
      clearInterval(timer);
      await new Promise((r) => setTimeout(r, 320));
      els.progress.hidden = true;
      showResult(data);
      toast('新书已生成，可以下载 IPA 了');
    } catch (err) {
      clearInterval(timer);
      els.progress.hidden = true;
      showError(err.message || '网络或服务器异常，请重试。');
    } finally {
      building = false;
      els.buildBtn.disabled = !baseReady;
      els.buildBtnText.textContent = '生成新书 IPA';
    }
  }

  // ------------------------------------------------------------------ 绑定
  setupDrop(els.coverZone, els.coverInput, (files) => applyCover(files[0]));
  setupDrop(els.iconZone, els.iconInput, (files) => applySmall('icon', files[0]));
  setupDrop(els.logoZone, els.logoInput, (files) => applySmall('logo', files[0]));
  setupDrop(els.chaptersZone, els.chaptersInput, addChapters);

  els.coverClear.addEventListener('click', clearCover);
  els.iconClear.addEventListener('click', (e) => clearSmall('icon', e));
  els.logoClear.addEventListener('click', (e) => clearSmall('logo', e));

  els.imagesBtn.addEventListener('click', () => els.imagesInput.click());
  els.imagesInput.addEventListener('change', () => {
    const files = [...els.imagesInput.files];
    els.imagesInput.value = '';
    if (files.length) addImages(files);
  });

  els.loadSample.addEventListener('click', loadSample);
  els.buildBtn.addEventListener('click', buildBook);

  // 初始化
  loadStatus();
  updatePreview();
})();
