
/* =============================================================================
 * SHSH 查询工具 · 前端交互脚本
 * -----------------------------------------------------------------------------
 * 模块：
 *   1. 通用工具（提示、剪贴板、下载、按钮状态）
 *   2. 网关自检 + 标签页切换
 *   3. 爱思 SHSH2 查询（列表 / generator / 单文件下载 / 批量 ZIP）
 *   4. Cydia SHSH 查询（列表 / 下载）
 *   5. TSS Saver 查询（存档地址 / 打开 / 复制 / 下载 ZIP）
 *   6. SHSH 修补（本地 BUID 清单）
 *   7. ECID 进制转换（Hex ↔ Dec）
 *   8. 页面交互（导航高亮、页脚计时器、悬浮按钮与主题）
 * ========================================================================== */
(() => {
  'use strict';

  /* ==========================================================================
   * 1. 通用工具
   * ======================================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const API_URL = './api.php';
  const GATEWAY_HINT = '接口网关 api.php 不可用，请确认已与 index.html 部署在同一目录并启用 PHP。';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function safeName(value) {
    return String(value == null ? '' : value).replace(/[^A-Za-z0-9._-]/g, '_');
  }

  /** 轻提示：最多同时展示 3 条 */
  function toast(message, type = 'info') {
    const wrap = $('#toastWrap');
    if (!wrap) return;
    const icons = { success: 'fa-circle-check', error: 'fa-circle-exclamation', info: 'fa-circle-info' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', 'status');
    el.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}"></i><span>${esc(message)}</span>`;
    wrap.appendChild(el);
    while (wrap.children.length > 3) wrap.removeChild(wrap.firstElementChild);
    setTimeout(() => {
      el.classList.add('is-leaving');
      setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  /** 复制文本（优先 Clipboard API，失败回退 execCommand） */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* 继续走回退方案 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  function downloadBlob(content, filename, mime = 'application/xml') {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1500);
  }

  function setBtnBusy(btn, busy, text = '处理中...') {
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML;
      btn.disabled = true;
      btn.classList.add('is-busy');
      btn.innerHTML = `<span class="spinner"></span><span>${esc(text)}</span>`;
    } else {
      btn.disabled = false;
      btn.classList.remove('is-busy');
      if (btn.dataset.idleHtml) {
        btn.innerHTML = btn.dataset.idleHtml;
        delete btn.dataset.idleHtml;
      }
    }
  }

  function placeholderHtml(text, spinning = false) {
    return `<div class="result-placeholder">
      <i class="fa-solid ${spinning ? 'fa-spinner fa-spin' : 'fa-inbox'}"></i>
      <p>${esc(text)}</p>
    </div>`;
  }

  function errorNotice(message) {
    return `<div class="notice error"><i class="fa-solid fa-triangle-exclamation"></i><div>${esc(message)}</div></div>`;
  }

  /** 并发池：最多 limit 个 worker 同时处理 items */
  async function runPool(items, limit, worker) {
    let cursor = 0;
    const size = Math.max(1, Math.min(limit, items.length));
    const runners = Array.from({ length: size }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        await worker(item);
      }
    });
    await Promise.all(runners);
  }

  /* ==========================================================================
   * 2. ECID 解析与进制换算（BigInt，任意长度精确换算）
   * ======================================================================== */
  const ECID_MAX_HEX = 16; // 64 位 ECID
  const ECID_MAX_DEC = 20;

  function cleanEcid(raw) {
    const value = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
    if (!value) return { ok: false, msg: '请输入 ECID' };

    let hexPart = value;
    let hasPrefix = false;
    if (/^0x/i.test(value)) {
      hasPrefix = true;
      hexPart = value.slice(2);
    }

    if (hasPrefix || /[a-fA-F]/.test(hexPart)) {
      if (!/^[0-9a-fA-F]+$/.test(hexPart)) {
        return { ok: false, msg: 'ECID 格式不正确：十六进制只能包含 0-9 与 a-f' };
      }
      const hex = hexPart.replace(/^0+/, '') || '0';
      if (hex.length > ECID_MAX_HEX) {
        return { ok: false, msg: 'ECID 超出 64 位范围（最多 16 位十六进制）' };
      }
      return { ok: true, dec: BigInt('0x' + hex).toString(), hex: hex.toUpperCase() };
    }

    if (/^[0-9]+$/.test(hexPart)) {
      const dec = hexPart.replace(/^0+/, '') || '0';
      if (dec.length > ECID_MAX_DEC || BigInt(dec) > 0xFFFFFFFFFFFFFFFFn) {
        return { ok: false, msg: 'ECID 超出 64 位范围' };
      }
      return { ok: true, dec, hex: BigInt(dec).toString(16).toUpperCase() };
    }

    return { ok: false, msg: 'ECID 格式不正确，请输入十进制数字或十六进制字符' };
  }

  function detectEcidType(raw) {
    let value = String(raw == null ? '' : raw).trim().toUpperCase();
    if (!value) return null;
    if (/^0X[0-9A-F]+$/.test(value)) value = value.slice(2);
    if (!/^[0-9A-F]+$/.test(value)) return null;
    if (/[A-F]/.test(value)) return 'hex';
    return 'dec';
  }

  /* ==========================================================================
   * 3. 接口请求与网关自检
   * ======================================================================== */
  let gatewayReady = false;

  async function apiGet(params, options = {}) {
    const qs = new URLSearchParams(params).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeout || 45000);
    let res;
    try {
      res = await fetch(`${API_URL}?${qs}`, { cache: 'no-store', signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        const timeoutErr = new Error('请求超时，请检查网络后重试');
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      const netErr = new Error(GATEWAY_HINT);
      netErr.code = 'GATEWAY_MISSING';
      throw netErr;
    }
    clearTimeout(timer);

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      const missingErr = new Error(GATEWAY_HINT);
      missingErr.code = 'GATEWAY_MISSING';
      throw missingErr;
    }
    try {
      return await res.json();
    } catch (_) {
      const parseErr = new Error('接口返回内容解析失败');
      parseErr.code = 'PARSE';
      throw parseErr;
    }
  }

  function describeError(err) {
    if (!err) return '未知错误，请稍后重试';
    if (err.code === 'GATEWAY_MISSING') return GATEWAY_HINT;
    return err.message || '网络异常，请稍后重试';
  }

  async function checkGateway() {
    const box = $('#gatewayAlert');
    if (!box) return;
    try {
      const data = await apiGet({ act: 'ping' }, { timeout: 12000 });
      if (!data || !data.ok || !data.curl) throw new Error('bad ping');
      gatewayReady = true;
      box.hidden = true;
    } catch (_) {
      gatewayReady = false;
      box.hidden = false;
      box.innerHTML = `<div class="notice error" style="margin-bottom:0">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <div><strong>接口网关不可用</strong>：未检测到 <code>api.php</code> 的正常响应。爱思 / Cydia 查询与存档检测需要把 <code>api.php</code> 与 <code>index.html</code> 放在同一目录并启用 PHP；SHSH 修补、TSS 存档地址生成与 ECID 转换不受影响，可直接使用。</div>
      </div>`;
    }
  }

  /* ==========================================================================
   * 4. 标签页切换
   * ======================================================================== */
  const TAB_NAMES = ['i4', 'cydia', 'tss', 'convert'];

  function activateTab(name) {
    if (!TAB_NAMES.includes(name)) return;
    $$('.tool-tab').forEach((btn) => {
      const on = btn.dataset.tab === name;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    $$('.tool-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${name}`);
    });
  }

  function initTabs() {
    const tablist = $('.tool-tabs');
    if (!tablist) return;

    tablist.addEventListener('click', (e) => {
      const btn = e.target.closest('.tool-tab');
      if (btn) activateTab(btn.dataset.tab);
    });

    tablist.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const tabs = $$('.tool-tab', tablist);
      const currentIndex = tabs.findIndex((t) => t.classList.contains('active'));
      if (currentIndex < 0) return;
      let next = currentIndex;
      if (e.key === 'ArrowLeft') next = (currentIndex - 1 + tabs.length) % tabs.length;
      if (e.key === 'ArrowRight') next = (currentIndex + 1) % tabs.length;
      if (e.key === 'Home') next = 0;
      if (e.key === 'End') next = tabs.length - 1;
      e.preventDefault();
      activateTab(tabs[next].dataset.tab);
      tabs[next].focus();
    });

    activateTab('i4');
  }

  /* ==========================================================================
   * 5. 爱思 SHSH2 查询
   * ======================================================================== */
  const I4_PAGE_SIZE = 10;
  const I4_32BIT_MODELS = new Set([
    'iPhone1,1', 'iPhone1,2', 'iPhone2,1',
    'iPhone3,1', 'iPhone3,2', 'iPhone3,3', 'iPhone4,1',
    'iPhone5,1', 'iPhone5,2', 'iPhone5,3', 'iPhone5,4',
    'iPad1,1', 'iPod1,1', 'iPod2,1', 'iPod3,1', 'iPod4,1', 'iPod5,1',
    'AppleTV2,1', 'AppleTV3,1', 'AppleTV3,2',
  ]);

  const i4State = {
    ecid: '',
    model: '',
    items: [],
    page: 1,
    tss: null,
    cache: new Map(),
    batchBusy: false,
  };

  const i4Key = (ios) => `${i4State.ecid}|${i4State.model}|${ios}`;

  function splitVersion(ios) {
    const m = String(ios).match(/^([^()]+)\(([^()]+)\)$/);
    if (m) return { version: m[1].trim(), build: m[2].trim() };
    return { version: String(ios), build: '' };
  }

  function i4IdlePlaceholder() {
    return placeholderHtml('输入 ECID 并选择设备型号后提交查询，结果会显示在这里');
  }

  function i4GenCellHtml(ios) {
    const entry = i4State.cache.get(i4Key(ios));
    if (!entry || entry.status === 'pending') {
      return '<span class="gen-loading"><span class="spinner"></span>加载中...</span>';
    }
    if (entry.status === 'ok') {
      return `<span class="mono">${esc(entry.generator)}</span>`;
    }
    return `<button type="button" class="gen-error" data-i4-act="retry" title="点击重试">
      <i class="fa-solid fa-triangle-exclamation"></i><span>${esc(entry.error || '获取失败')}</span>
    </button>`;
  }

  function i4RowHtml(ios) {
    const { version, build } = splitVersion(ios);
    const entry = i4State.cache.get(i4Key(ios));
    const ready = entry && entry.status === 'ok';
    return `<tr data-ios="${esc(ios)}">
      <td>
        <button type="button" class="link-btn" data-i4-act="open" title="点击打开爱思端源文件">
          <span class="version-number">${esc(version)}</span>
          ${build ? `<span class="version-build">(${esc(build)})</span>` : ''}
        </button>
      </td>
      <td class="gen-cell">${i4GenCellHtml(ios)}</td>
      <td class="col-center"><button type="button" class="btn-primary btn-sm" data-i4-act="download" ${ready ? '' : 'disabled'}>下载</button></td>
    </tr>`;
  }

  function windowPages(current, total) {
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const set = new Set([1, total, current, current - 1, current + 1]);
    if (current <= 3) [2, 3, 4].forEach((n) => set.add(n));
    if (current >= total - 2) [total - 1, total - 2, total - 3].forEach((n) => set.add(n));
    const nums = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
    const out = [];
    let prev = 0;
    nums.forEach((n) => {
      if (prev && n - prev > 1) out.push('...');
      out.push(n);
      prev = n;
    });
    return out;
  }

  function i4PaginationHtml(page, totalPages) {
    const buttons = [`<button type="button" class="page-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>上一页</button>`];
    windowPages(page, totalPages).forEach((p) => {
      if (p === '...') buttons.push('<span class="page-ellipsis">…</span>');
      else buttons.push(`<button type="button" class="page-btn ${p === page ? 'active' : ''}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`);
    });
    buttons.push(`<button type="button" class="page-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>下一页</button>`);
    return `<div class="pagination">${buttons.join('')}</div>
      <div class="page-info">当前页码：第 ${page} / ${totalPages} 页</div>`;
  }

  function renderI4Result() {
    const box = $('#i4Result');
    if (!box) return;
    const s = i4State;

    if (!s.ecid) {
      box.innerHTML = i4IdlePlaceholder();
      return;
    }

    const meta = `<div class="result-meta">
      <span>ECID：<strong>${esc(s.ecid)}</strong></span>
      <span>设备型号：<strong>${esc(s.model)}</strong></span>
      <span>记录数：<strong>${s.items.length}</strong> 条</span>
    </div>`;

    if (s.items.length === 0) {
      box.innerHTML = `${meta}
        <div class="notice info"><i class="fa-solid fa-circle-info"></i>
          <div>查询完成，但爱思服务器上暂无该 ECID + 型号对应的 SHSH2 备份记录。请确认 ECID 与设备型号是否匹配后重试。</div>
        </div>`;
      return;
    }

    const totalPages = Math.max(1, Math.ceil(s.items.length / I4_PAGE_SIZE));
    const page = Math.min(Math.max(1, s.page), totalPages);
    s.page = page;
    const slice = s.items.slice((page - 1) * I4_PAGE_SIZE, page * I4_PAGE_SIZE);

    const parts = [];
    parts.push(meta);
    parts.push(`<div class="notice success"><i class="fa-solid fa-circle-check"></i>
      <div><strong>查询成功！</strong> <span class="badge">下载功能仅为试验性</span><br>
      点击版本号可打开爱思端源文件；A6 及以下（32 位）设备的 SHSH 文件需自行修复后再使用。</div></div>`);

    if (s.tss && s.tss.exists && Array.isArray(s.tss.versions) && s.tss.versions.length) {
      parts.push(`<div class="link-card">
        <i class="fa-solid fa-link"></i>
        <div>
          <strong>发现 TSSsaver 备份</strong>（${esc(s.tss.versions.join('、'))}）
          <a href="${esc(s.tss.url)}" target="_blank" rel="noopener noreferrer">${esc(s.tss.url)}</a>
          <small>该 ECID 在 TSS Saver 上同样留有存档，可作为补充下载来源。</small>
        </div>
      </div>`);
    }

    parts.push(`<div class="result-toolbar">
      <button type="button" class="btn-primary" id="i4BatchBtn" ${s.batchBusy ? 'disabled' : ''}>
        <i class="fa-solid fa-file-zipper"></i><span>批量下载全部 SHSH2（${s.items.length} 个版本）</span>
      </button>
    </div>`);
    parts.push(`<div class="progress" id="i4Progress" hidden>
      <div class="progress-track"><div class="progress-fill"></div></div>
      <div class="progress-text"></div>
    </div>`);
    parts.push(`<div class="data-table-wrap">
      <table class="data-table" aria-label="爱思 SHSH2 查询结果">
        <thead><tr>
          <th style="width:24%">iOS 版本</th>
          <th style="width:46%">generator 值</th>
          <th style="width:30%" class="col-center">操作</th>
        </tr></thead>
        <tbody>${slice.map((item) => i4RowHtml(item.ios)).join('')}</tbody>
      </table>
    </div>`);
    if (totalPages > 1) parts.push(i4PaginationHtml(page, totalPages));

    box.innerHTML = parts.join('');
  }

  function i4FetchShsh(ios) {
    const key = i4Key(ios);
    const existing = i4State.cache.get(key);
    if (existing) {
      if (existing.promise) return existing.promise;
      return Promise.resolve(existing);
    }
    const entry = { status: 'pending', promise: null };
    entry.promise = apiGet({ act: 'i4_shsh', ecid: i4State.ecid, model: i4State.model, ios })
      .then((data) => {
        if (data && data.success && data.content) {
          entry.status = 'ok';
          entry.generator = data.generator || '未知 generator';
          entry.content = data.content;
          entry.sourceUrl = data.sourceUrl || '';
        } else {
          entry.status = 'error';
          entry.error = (data && data.message) ? data.message : '获取失败';
        }
        return entry;
      })
      .catch((err) => {
        entry.status = 'error';
        entry.error = describeError(err);
        return entry;
      });
    i4State.cache.set(key, entry);
    return entry.promise;
  }

  function updateI4Row(ios) {
    const entry = i4State.cache.get(i4Key(ios));
    const row = $$('#i4Result tr[data-ios]').find((r) => r.dataset.ios === ios);
    if (!row) return;
    const cell = row.querySelector('.gen-cell');
    const btn = row.querySelector('[data-i4-act="download"]');
    if (cell) cell.innerHTML = i4GenCellHtml(ios);
    if (btn) btn.disabled = !(entry && entry.status === 'ok');
  }

  function i4HydrateVisibleRows() {
    const visible = $$('#i4Result tbody tr[data-ios]').map((row) => row.dataset.ios);
    visible.forEach(updateI4Row);
    const missing = visible.filter((ios) => !i4State.cache.get(i4Key(ios)));
    if (!missing.length) return;
    // 适当限制并发，避免一次性向后端与爱思发起过多请求
    runPool(missing, 4, async (ios) => {
      await i4FetchShsh(ios);
      updateI4Row(ios);
    });
  }

  function i4SetProgress(pct, text) {
    const fill = $('#i4Progress .progress-fill');
    const label = $('#i4Progress .progress-text');
    if (fill) fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (label) label.textContent = text;
  }

  function i4FinishBatch(delay) {
    setTimeout(() => {
      i4State.batchBusy = false;
      const btn = $('#i4BatchBtn');
      if (btn) btn.disabled = false;
      const progress = $('#i4Progress');
      if (progress) progress.hidden = true;
    }, delay);
  }

  function i4SingleFileName(ios) {
    return `${i4State.ecid}_${i4State.model}_${String(ios).replace(/\s+/g, '_')}.plist`;
  }

  function i4ZipFileName(ios) {
    const { version, build } = splitVersion(ios);
    return `${safeName(i4State.ecid)}_${safeName(i4State.model)}_${safeName(version)}${build ? `_${safeName(build)}` : ''}.plist`;
  }

  async function i4BatchDownload() {
    const s = i4State;
    if (s.batchBusy || !s.items.length) return;
    s.batchBusy = true;
    const batchBtn = $('#i4BatchBtn');
    if (batchBtn) batchBtn.disabled = true;
    const progress = $('#i4Progress');
    if (progress) progress.hidden = false;
    i4SetProgress(2, `准备获取 ${s.items.length} 个版本的 SHSH…`);

    const all = s.items.map((item) => item.ios);
    const files = [];
    let done = 0;

    await runPool(all, 3, async (ios) => {
      const entry = await i4FetchShsh(ios);
      updateI4Row(ios);
      done += 1;
      i4SetProgress(2 + Math.round((done / all.length) * 68), `正在获取：${done} / ${all.length} · ${ios}`);
      if (entry.status === 'ok' && entry.content) {
        files.push({ name: i4ZipFileName(ios), content: entry.content });
      }
    });

    if (!files.length) {
      i4SetProgress(100, '没有获取到任何 SHSH 文件');
      toast('没有可下载的 SHSH 文件', 'error');
      i4FinishBatch(2600);
      return;
    }

    if (typeof JSZip === 'undefined') {
      i4SetProgress(72, `ZIP 组件未加载，改为逐个下载 ${files.length} 个文件…`);
      for (let i = 0; i < files.length; i += 1) {
        downloadBlob(files[i].content, files[i].name);
        i4SetProgress(72 + Math.round(((i + 1) / files.length) * 28), `逐个下载：${i + 1} / ${files.length}`);
        // eslint-disable-next-line no-await-in-loop
        await sleep(450);
      }
      toast(`已开始逐个下载 ${files.length} 个文件`, 'success');
      i4FinishBatch(2600);
      return;
    }

    i4SetProgress(72, '正在生成 ZIP 压缩包…');
    try {
      const zip = new JSZip();
      files.forEach((f) => zip.file(f.name, f.content));
      const blob = await zip.generateAsync({ type: 'blob' }, (meta) => {
        i4SetProgress(72 + Math.round(meta.percent * 0.28), `正在生成 ZIP：${Math.round(meta.percent)}%`);
      });
      const zipName = `SHSH2_${safeName(s.ecid)}_${safeName(s.model)}_${Date.now()}.zip`;
      downloadBlob(blob, zipName, 'application/zip');
      i4SetProgress(100, `下载完成！共打包 ${files.length} 个 SHSH 文件`);
      toast(`已生成 ZIP（${files.length} 个文件）`, 'success');
    } catch (err) {
      i4SetProgress(100, `ZIP 生成失败：${err && err.message ? err.message : '未知错误'}`);
      toast('ZIP 生成失败', 'error');
    }
    i4FinishBatch(3200);
  }

  async function i4Query(cleaned, model) {
    const box = $('#i4Result');
    const submitBtn = $('#i4Submit');
    i4State.ecid = cleaned.dec;
    i4State.model = model;
    i4State.items = [];
    i4State.page = 1;
    i4State.tss = null;
    i4State.cache = new Map();

    box.innerHTML = placeholderHtml('正在查询爱思 SHSH 记录，请稍候…', true);
    setBtnBusy(submitBtn, true, '查询中...');

    let data;
    try {
      data = await apiGet({ act: 'i4_list', ecid: cleaned.dec, model });
    } catch (err) {
      setBtnBusy(submitBtn, false);
      box.innerHTML = errorNotice(describeError(err));
      return;
    }
    setBtnBusy(submitBtn, false);

    if (!data || !data.success) {
      box.innerHTML = errorNotice((data && data.message) ? data.message : '查询失败，请稍后重试');
      return;
    }

    i4State.items = Array.isArray(data.items)
      ? data.items.filter((item) => item && typeof item.ios === 'string' && item.ios)
      : [];
    i4State.tss = data.tsssaver || null;

    renderI4Result();
    if (i4State.items.length) i4HydrateVisibleRows();
  }

  function initI4() {
    const form = $('#i4Form');
    if (!form) return;

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (i4State.batchBusy) {
        toast('批量下载进行中，请等待完成后再查询', 'info');
        return;
      }
      const cleaned = cleanEcid($('#i4Ecid').value);
      if (!cleaned.ok) {
        toast(cleaned.msg, 'error');
        $('#i4Ecid').focus();
        return;
      }
      const model = $('#i4Model').value;
      if (!model) {
        toast('请选择设备型号', 'error');
        return;
      }
      i4Query(cleaned, model);
    });

    const resetBtn = $('#i4Reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (i4State.batchBusy) {
          toast('批量下载进行中，请稍候', 'info');
          return;
        }
        $('#i4Ecid').value = '';
        i4State.ecid = '';
        i4State.model = '';
        i4State.items = [];
        i4State.page = 1;
        i4State.tss = null;
        i4State.cache = new Map();
        $('#i4Result').innerHTML = i4IdlePlaceholder();
      });
    }

    const result = $('#i4Result');
    result.innerHTML = i4IdlePlaceholder();
    result.addEventListener('click', async (e) => {
      const batchBtn = e.target.closest('#i4BatchBtn');
      if (batchBtn) {
        i4BatchDownload();
        return;
      }

      const pageBtn = e.target.closest('.page-btn');
      if (pageBtn) {
        if (pageBtn.disabled || i4State.batchBusy) {
          if (i4State.batchBusy) toast('批量下载进行中，请稍候', 'info');
          return;
        }
        const page = Number(pageBtn.dataset.page);
        if (!page || page === i4State.page) return;
        i4State.page = page;
        renderI4Result();
        i4HydrateVisibleRows();
        return;
      }

      const row = e.target.closest('tr[data-ios]');
      if (!row) return;
      const ios = row.dataset.ios;

      const openBtn = e.target.closest('[data-i4-act="open"]');
      const downloadBtn = e.target.closest('[data-i4-act="download"]');
      const retryBtn = e.target.closest('[data-i4-act="retry"]');

      if (retryBtn) {
        if (i4State.batchBusy) return;
        i4State.cache.delete(i4Key(ios));
        updateI4Row(ios);
        i4FetchShsh(ios).then(() => updateI4Row(ios));
        return;
      }

      if (openBtn) {
        // 先同步开窗，避免异步回调里被浏览器拦截
        const win = window.open('', '_blank');
        if (!win) {
          toast('浏览器拦截了弹出窗口，请允许后重试', 'error');
          return;
        }
        try { win.opener = null; } catch (_) { /* ignore */ }
        const entry = await i4FetchShsh(ios);
        updateI4Row(ios);
        if (entry.status === 'ok' && entry.sourceUrl) {
          win.location.href = entry.sourceUrl;
        } else {
          try { win.close(); } catch (_) { /* ignore */ }
          toast(entry.status === 'error' ? `源文件地址获取失败：${entry.error}` : '源文件地址暂不可用', 'error');
        }
        return;
      }

      if (downloadBtn) {
        if (downloadBtn.disabled) return;
        const entry = await i4FetchShsh(ios);
        if (entry.status !== 'ok' || !entry.content) {
          toast(entry.error ? `SHSH 获取失败：${entry.error}` : 'SHSH 尚未就绪，请稍候', 'error');
          return;
        }
        if (I4_32BIT_MODELS.has(i4State.model)) {
          const go = window.confirm('注意：32 位设备（A6 及以下处理器）的 SHSH 文件需要修复后才能使用，仍要下载吗？');
          if (!go) return;
        }
        downloadBlob(entry.content, i4SingleFileName(ios));
        toast('已开始下载 SHSH 文件', 'success');
      }
    });
  }

  /* ==========================================================================
   * 6. Cydia SHSH 查询
   * ======================================================================== */
  const cydiaState = { ecid: '', items: [] };

  function cydiaIdlePlaceholder() {
    return placeholderHtml('输入 ECID 后点击「立即查询」，即可查看 Cydia 已保存的 SHSH');
  }

  function renderCydiaResult() {
    const box = $('#cydiaResult');
    if (!box) return;
    const s = cydiaState;
    if (!s.ecid) {
      box.innerHTML = cydiaIdlePlaceholder();
      return;
    }

    const meta = `<div class="result-meta">
      <span>ECID：<strong>${esc(s.ecid)}</strong></span>
      <span>记录数：<strong>${s.items.length}</strong> 条</span>
    </div>`;

    if (!s.items.length) {
      box.innerHTML = `${meta}
        <div class="notice info"><i class="fa-solid fa-circle-info"></i>
          <div>未在 Cydia 找到该 ECID 的 SHSH 备份记录。</div>
        </div>`;
      return;
    }

    const rows = s.items.map((item, index) => `<tr>
      <td><span class="mono">${esc(item.model)}</span></td>
      <td>
        <span class="version-number">${esc(item.firmware)}</span>
        ${item.build ? `<span class="version-build">（${esc(item.build)}）</span>` : ''}
      </td>
      <td class="col-center">
        <button type="button" class="btn-primary btn-sm" data-cydia-idx="${index}">
          <i class="fa-solid fa-download"></i><span>下载</span>
        </button>
      </td>
    </tr>`).join('');

    box.innerHTML = `${meta}
      <div class="notice success"><i class="fa-solid fa-circle-check"></i>
        <div><strong>查询到以下结果</strong>，点击下载即可获取对应版本的 SHSH 文件。</div>
      </div>
      <div class="data-table-wrap">
        <table class="data-table" aria-label="Cydia SHSH 查询结果">
          <thead><tr>
            <th style="width:30%">设备型号</th>
            <th style="width:40%">iOS 版本</th>
            <th style="width:30%" class="col-center">下载</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  async function cydiaDownload(item, btn) {
    const s = cydiaState;
    if (!s.ecid) return;
    setBtnBusy(btn, true, '准备中');
    try {
      const qs = new URLSearchParams({
        act: 'cydia_dl',
        ecid: s.ecid,
        model: item.model,
        firmware: item.firmware,
        build: item.build || '',
      }).toString();
      const res = await fetch(`${API_URL}?${qs}`, { cache: 'no-store' });
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || '下载失败');
      }
      if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）`);
      const blob = await res.blob();
      const name = `${s.ecid}_${item.model}_${item.firmware}${item.build ? `_${item.build}` : ''}.shsh`
        .replace(/[^A-Za-z0-9_.\-]/g, '_');
      downloadBlob(blob, name, 'application/octet-stream');
      toast('已开始下载 SHSH 文件', 'success');
    } catch (err) {
      toast(describeError(err), 'error');
    } finally {
      setBtnBusy(btn, false);
    }
  }

  function initCydia() {
    const form = $('#cydiaForm');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cleaned = cleanEcid($('#cydiaEcid').value);
      if (!cleaned.ok) {
        toast(cleaned.msg, 'error');
        $('#cydiaEcid').focus();
        return;
      }
      const box = $('#cydiaResult');
      const btn = $('#cydiaSubmit');
      cydiaState.ecid = cleaned.dec;
      cydiaState.items = [];
      box.innerHTML = placeholderHtml('正在查询 Cydia SHSH 记录，请稍候…', true);
      setBtnBusy(btn, true, '查询中...');

      let data;
      try {
        data = await apiGet({ act: 'cydia_list', ecid: cleaned.dec });
      } catch (err) {
        setBtnBusy(btn, false);
        box.innerHTML = errorNotice(describeError(err));
        return;
      }
      setBtnBusy(btn, false);

      if (!data || !data.success) {
        box.innerHTML = errorNotice((data && data.message) ? data.message : '查询失败，请稍后重试');
        return;
      }

      cydiaState.items = Array.isArray(data.items)
        ? data.items.filter((item) => item && item.model && item.firmware)
        : [];
      renderCydiaResult();
    });

    renderCydiaResult();
    $('#cydiaResult').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cydia-idx]');
      if (!btn) return;
      const item = cydiaState.items[Number(btn.dataset.cydiaIdx)];
      if (item) cydiaDownload(item, btn);
    });
  }

  /* ==========================================================================
   * 7. TSS Saver 查询
   * ======================================================================== */
  const tssState = { ecid: '', url: '' };

  function tssIdlePlaceholder() {
    return placeholderHtml('输入 ECID 后点击「点击查询」，生成 TSS Saver 存档地址');
  }

  function renderTssResult(state) {
    const box = $('#tssResult');
    if (!box) return;
    const s = tssState;
    if (!s.url) {
      box.innerHTML = tssIdlePlaceholder();
      return;
    }

    const dlUrl = `https://stor.tsssaver.1conan.com/shsh/download/${s.ecid}`;
    const meta = `<div class="result-meta">
      <span>ECID：<strong>${esc(s.ecid)}</strong></span>
      <span>存档地址：<strong>${esc(s.url)}</strong></span>
    </div>`;

    let statusHtml = '';
    if (state.status === 'checking') {
      statusHtml = `<div class="notice info"><i class="fa-solid fa-spinner fa-spin"></i>
        <div>正在检测该 ECID 在 TSS Saver 上的存档目录…</div></div>`;
    } else if (state.status === 'done') {
      if (state.exists) {
        statusHtml = `<div class="notice success"><i class="fa-solid fa-circle-check"></i>
          <div><strong>已检测到 TSS Saver 存档</strong>，共 ${state.versions.length} 个 iOS 版本：<br>
          <span class="mono">${esc(state.versions.join('、'))}</span></div></div>`;
      } else {
        statusHtml = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
          <div>暂未检测到该 ECID 的存档目录。你仍可打开下方地址确认，或前往
          <a class="inline-link" href="https://tsssaver.1conan.com/" target="_blank" rel="noopener noreferrer">tsssaver.1conan.com</a>
          提交备份（官网提交需要完成人机验证）。</div></div>`;
      }
    } else {
      statusHtml = errorNotice(state.message || '存档检测失败');
    }

    box.innerHTML = `${meta}${statusHtml}
      <div class="url-box">
        <label class="kv-label" for="tssUrl">TSS Saver 存档地址</label>
        <textarea id="tssUrl" readonly rows="2">${esc(s.url)}</textarea>
      </div>
      <div class="action-row">
        <a class="btn-primary" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">
          <i class="fa-solid fa-arrow-up-right-from-square"></i><span>打开</span>
        </a>
        <button type="button" class="btn-ghost" data-tss-act="copy">
          <i class="fa-regular fa-copy"></i><span>复制</span>
        </button>
        <a class="btn-ghost" href="${esc(dlUrl)}" target="_blank" rel="noopener noreferrer">
          <i class="fa-solid fa-download"></i><span>下载 ZIP</span>
        </a>
      </div>`;
  }

  function initTss() {
    const form = $('#tssForm');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cleaned = cleanEcid($('#tssEcid').value);
      if (!cleaned.ok) {
        toast(cleaned.msg, 'error');
        $('#tssEcid').focus();
        return;
      }
      tssState.ecid = cleaned.dec;
      tssState.url = `https://stor.tsssaver.1conan.com/shsh/${cleaned.dec}/`;
      renderTssResult({ status: 'checking' });

      try {
        const data = await apiGet({ act: 'tss_check', ecid: cleaned.dec }, { timeout: 30000 });
        if (tssState.ecid !== cleaned.dec) return;
        if (!data || !data.success) {
          renderTssResult({ status: 'error', message: (data && data.message) ? data.message : '存档检测失败' });
          return;
        }
        renderTssResult({
          status: 'done',
          exists: !!data.exists,
          versions: Array.isArray(data.versions) ? data.versions : [],
        });
      } catch (err) {
        if (tssState.ecid !== cleaned.dec) return;
        const isMissing = err && err.code === 'GATEWAY_MISSING';
        renderTssResult({
          status: 'error',
          message: isMissing ? '接口网关不可用，无法检测存档状态；上方存档地址仍可正常打开。' : describeError(err),
        });
      }
    });

    renderTssResult({});
    $('#tssResult').addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-tss-act="copy"]');
      if (!copyBtn || !tssState.url) return;
      const ok = await copyText(tssState.url);
      toast(ok ? '存档地址已复制到剪贴板' : '复制失败，请手动选择文本复制', ok ? 'success' : 'error');
    });
  }


  /* ==========================================================================
   * 8. SHSH 修补（BUID 清单爬取自 jjr.one，已本地化，不再请求其服务器）
   * ======================================================================== */
  const PATCH_BUID_RE = /VFJFQ[^<]*?(?=<\/data>)/;
  const PATCH_REMOVE_KEYS = [
    'AppleLogo', 'BatteryCharging', 'BatteryCharging0', 'BatteryCharging1',
    'BatteryFull', 'BatteryLow0', 'BatteryLow1', 'BatteryPlugin',
    'DeviceTree', 'RecoveryMode', 'iBoot', 'iBEC', 'KernelCache', 'RestoreRamDisk',
  ];
  const patchState = { xml: '', filename: '', busy: false };
  const BUID_CATALOG_URL = './shsh_buid.json';
  let buidCatalogPromise = null;

  /** 加载并缓存本地 BUID 清单：返回 Map<型号, BUID> */
  function loadBuidCatalog() {
    if (!buidCatalogPromise) {
      buidCatalogPromise = fetch(BUID_CATALOG_URL)
        .then((res) => {
          if (!res.ok) throw new Error();
          return res.json();
        })
        .then((data) => {
          const map = new Map();
          (data.groups || []).forEach((group) => {
            const buid = String(group.buid || '').trim();
            if (!/^VFJFQ[0-9A-Za-z+/=]+$/.test(buid)) return;
            (group.models || []).forEach((model) => map.set(model, buid));
          });
          if (!map.size) throw new Error();
          return map;
        })
        .catch(() => {
          buidCatalogPromise = null;
          throw new Error('本地 BUID 清单 shsh_buid.json 加载失败，请确认文件与页面放在同一目录');
        });
    }
    return buidCatalogPromise;
  }

  function patchExtractBuid(xmlText) {
    const m = String(xmlText || '').match(PATCH_BUID_RE);
    return m ? m[0] : '';
  }

  /** 收集文档中所有 <key>Blob</key><data>…</data> 的 data 节点（文档顺序） */
  function patchFindBlobData(xmlDoc) {
    const out = [];
    const keys = xmlDoc.getElementsByTagName('key');
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if ((key.textContent || '').trim() !== 'Blob') continue;
      const next = key.nextElementSibling;
      if (next && next.tagName === 'data') out.push(next);
    }
    return out;
  }

  /** 在本地修补 SHSH：删除多余条目，把 BUID 追加到前两个 Blob 的 data 末尾 */
  function patchShshXml(userXml, buid) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(userXml, 'text/xml');
    if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
      throw new Error('上传的 SHSH 文件不是有效的 XML / plist 文件');
    }

    if (patchExtractBuid(userXml)) {
      return { success: false, alreadyPatched: true, message: 'SHSH 完整，或者已经修补过，不需要修补！', xml: userXml };
    }

    const keys = xmlDoc.getElementsByTagName('key');
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i];
      if (!PATCH_REMOVE_KEYS.includes((key.textContent || '').trim())) continue;
      const parent = key.parentNode;
      const next = key.nextElementSibling;
      parent.removeChild(key);
      if (next) parent.removeChild(next);
    }

    const allBlobs = patchFindBlobData(xmlDoc);
    const targetBlobs = allBlobs.slice(0, 2);
    if (targetBlobs.length < 2) {
      throw new Error(`无法找到所需的 Blob 节点（找到 ${allBlobs.length} 个，需要 2 个）`);
    }

    const suffix = buid.trim();
    targetBlobs.forEach((dataNode) => {
      dataNode.textContent = (dataNode.textContent || '') + suffix;
    });

    const modifiedXml = new XMLSerializer().serializeToString(xmlDoc);
    if (patchExtractBuid(modifiedXml)) {
      return { success: true, message: 'SHSH 修补完成！', xml: modifiedXml };
    }
    return { success: false, message: 'SHSH 修补失败！', xml: userXml };
  }

  function patchIdlePlaceholder() {
    return placeholderHtml('填写 ECID、选择型号并上传 SHSH 文件后，点击「开始修补」');
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(String((e.target && e.target.result) || ''));
      reader.onerror = () => reject(new Error('读取 SHSH 文件失败，请重新选择文件'));
      reader.readAsText(file);
    });
  }

  function initPatch() {
    const form = $('#patchForm');
    if (!form) return;

    const ecidInput = $('#patchEcid');
    const modelSelect = $('#patchModel');
    const fileInput = $('#patchFile');
    const uploadArea = $('#patchUploadArea');
    const fileNameEl = $('#patchFileName');
    const resultBox = $('#patchResult');
    const submitBtn = $('#patchSubmit');

    const defaultUploadIcon = 'fa-cloud-arrow-up';
    resultBox.innerHTML = patchIdlePlaceholder();

    function syncFileLabel() {
      const file = fileInput.files && fileInput.files[0];
      const icon = uploadArea.querySelector('i');
      if (file) {
        fileNameEl.textContent = file.name;
        uploadArea.classList.add('has-file');
        if (icon) icon.className = 'fa-solid fa-file-code';
      } else {
        fileNameEl.textContent = '点击选择 SHSH 文件';
        uploadArea.classList.remove('has-file');
        if (icon) icon.className = 'fa-solid ' + defaultUploadIcon;
      }
    }

    fileInput.addEventListener('change', syncFileLabel);

    $('#patchReset').addEventListener('click', () => {
      if (patchState.busy) return;
      ecidInput.value = '';
      modelSelect.value = '';
      fileInput.value = '';
      patchState.xml = '';
      patchState.filename = '';
      syncFileLabel();
      resultBox.innerHTML = patchIdlePlaceholder();
    });

    resultBox.addEventListener('click', (e) => {
      if (!e.target.closest('[data-patch-act="download"]')) return;
      if (!patchState.xml) return;
      downloadBlob(patchState.xml, 'patched_' + patchState.filename, 'application/xml');
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (patchState.busy) return;

      let ecid = ecidInput.value.trim();
      if (!ecid) {
        toast('请输入设备 ECID', 'error');
        ecidInput.focus();
        return;
      }
      if (/^0x/i.test(ecid)) ecid = ecid.slice(2);
      ecid = ecid.toUpperCase();
      if (!/^[0-9A-F]{1,16}$/.test(ecid)) {
        toast('ECID 格式不正确：请输入 1–16 位十六进制字符', 'error');
        ecidInput.focus();
        return;
      }
      const model = modelSelect.value;
      if (!model) {
        toast('请选择设备型号', 'error');
        modelSelect.focus();
        return;
      }
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        toast('请上传 SHSH 文件', 'error');
        fileInput.focus();
        return;
      }

      patchState.busy = true;
      patchState.xml = '';
      patchState.filename = '';
      setBtnBusy(submitBtn, true, '修补中...');
      resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-spinner fa-spin"></i>
        <div><strong>正在读取 SHSH 文件…</strong></div></div>`;

      try {
        const userXml = await readFileAsText(file);
        resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-spinner fa-spin"></i>
          <div><strong>正在匹配 ${esc(model)} 的 BUID 并修补 SHSH…</strong></div></div>`;

        const catalog = await loadBuidCatalog();
        const buid = catalog.get(model);
        if (!buid) {
          throw new Error(`SHSH 修补失败：本地清单中没有型号 ${model} 的 BUID（仅支持部分 A4–A6 设备）`);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));

        const patched = patchShshXml(userXml, buid);

        if (patched.alreadyPatched) {
          resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
            <div><strong>SHSH 完整，或者已经修补过，不需要修补！</strong>未生成新的文件。</div></div>`;
          return;
        }
        if (!patched.success) {
          resultBox.innerHTML = errorNotice(patched.message || 'SHSH 修补失败！');
          return;
        }

        patchState.xml = patched.xml;
        patchState.filename = file.name;
        downloadBlob(patched.xml, 'patched_' + file.name, 'application/xml');
        resultBox.innerHTML = `<div class="notice success"><i class="fa-solid fa-circle-check"></i>
          <div><strong>SHSH 修补完成！</strong>已匹配 BUID 并写入前 2 个 Blob 节点，修补后的文件已开始下载（<code>patched_${esc(file.name)}</code>）。
          <div class="action-row">
            <button type="button" class="btn-primary btn-sm" data-patch-act="download">
              <i class="fa-solid fa-download" aria-hidden="true"></i><span>重新下载</span>
            </button>
          </div></div></div>`;
      } catch (err) {
        resultBox.innerHTML = errorNotice(describeError(err));
      } finally {
        patchState.busy = false;
        setBtnBusy(submitBtn, false);
      }
    });
  }

  /* ==========================================================================
   * 9. ECID 进制转换
   * ======================================================================== */
  function renderConvertIdle() {
    const box = $('#convertResult');
    if (box) box.innerHTML = placeholderHtml('输入 ECID 并点击「转换」，结果会显示在这里');
  }

  function convertEcid() {
    const modeEl = $('#convertMode');
    const inputEl = $('#convertInput');
    const box = $('#convertResult');
    const raw = inputEl.value.trim();

    if (!raw) {
      toast('请输入需要转换的 ECID', 'error');
      inputEl.focus();
      return;
    }

    const detected = detectEcidType(raw);
    if (!detected) {
      toast('无法识别的 ECID，请输入十进制数字或十六进制字符', 'error');
      inputEl.focus();
      return;
    }

    const mode = modeEl.value;
    let result;
    let typeText;
    let modeText;

    if (mode === 'hex2dec') {
      let hex = raw.replace(/^0x/i, '');
      if (detected !== 'hex') {
        if (!window.confirm('检测到输入可能是十进制，是否强制按十六进制转换？')) {
          modeEl.value = 'dec2hex';
          return;
        }
        typeText = '十进制（强制按十六进制）';
      } else {
        typeText = '十六进制';
      }
      if (!/^[0-9a-fA-F]+$/.test(hex)) {
        toast('该输入包含非十六进制字符，无法按十六进制转换', 'error');
        return;
      }
      result = BigInt('0x' + hex).toString();
      modeText = 'Hex → Dec';
    } else {
      if (detected !== 'dec') {
        if (!window.confirm('检测到输入可能是十六进制，是否强制按十进制转换？')) {
          modeEl.value = 'hex2dec';
          return;
        }
        typeText = '十六进制（强制按十进制）';
      } else {
        typeText = '十进制';
      }
      if (!/^\d+$/.test(raw)) {
        toast('该输入包含非十进制字符，无法按十进制转换', 'error');
        return;
      }
      result = BigInt(raw).toString(16).toUpperCase();
      modeText = 'Dec → Hex';
    }

    const outputLabel = mode === 'hex2dec' ? '转换结果（十进制）' : '转换结果（十六进制）';
    box.innerHTML = `
      <div class="kv-grid">
        <div class="kv-item"><div class="kv-label">检测类型</div><div class="kv-value">${esc(typeText)}</div></div>
        <div class="kv-item"><div class="kv-label">转换模式</div><div class="kv-value">${esc(modeText)}</div></div>
      </div>
      <div class="url-box">
        <label class="kv-label" for="convertOutput">${outputLabel}</label>
        <textarea id="convertOutput" readonly rows="2">${esc(result)}</textarea>
      </div>
      <div class="action-row">
        <button type="button" class="btn-ghost" data-conv-act="copy">
          <i class="fa-regular fa-copy"></i><span>复制结果</span>
        </button>
      </div>`;
  }

  function initConvert() {
    const form = $('#convertForm');
    if (!form) return;

    const inputEl = $('#convertInput');
    const modeEl = $('#convertMode');

    inputEl.addEventListener('input', () => {
      const type = detectEcidType(inputEl.value);
      if (type === 'hex') modeEl.value = 'hex2dec';
      else if (type === 'dec') modeEl.value = 'dec2hex';
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      convertEcid();
    });

    renderConvertIdle();
    $('#convertResult').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-conv-act="copy"]');
      if (!btn) return;
      const output = $('#convertOutput');
      if (!output) return;
      const ok = await copyText(output.value);
      toast(ok ? '转换结果已复制到剪贴板' : '复制失败，请手动选择文本复制', ok ? 'success' : 'error');
    });
  }

  /* ==========================================================================
   * 10. 页面交互：导航高亮、页脚计时器、FAB 与主题
   * ======================================================================== */

  /** 8.1 导航高亮（跟随滚动位置） */
  function initNavHighlight() {
    const navLinks = $$('nav ul li a');
    if (!navLinks.length) return;

    const sections = [];
    let lockUntil = 0;
    let lockedLink = null;
    let scrollTicking = false;

    function buildSectionsMap() {
      sections.length = 0;
      navLinks.forEach((link) => {
        const hash = link.getAttribute('href');
        if (!hash || hash === '#') return;
        const el = document.querySelector(hash);
        if (el) sections.push({ el, link });
      });
    }

    function setActive(link) {
      navLinks.forEach((item) => {
        const isActive = item === link;
        item.classList.toggle('active', isActive);
        if (isActive) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      });
    }

    function resolveCurrentLink() {
      if (!sections.length) return null;
      const offset = window.innerHeight * 0.4;
      let current = sections[0].link;
      sections.forEach((section) => {
        if (section.el.getBoundingClientRect().top <= offset) current = section.link;
      });
      const reachedBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (reachedBottom) current = sections[sections.length - 1].link;
      return current;
    }

    function updateActive() {
      if (Date.now() < lockUntil && lockedLink) {
        setActive(lockedLink);
        return;
      }
      setActive(resolveCurrentLink());
    }

    navLinks.forEach((link) => {
      link.addEventListener('click', () => {
        lockedLink = link;
        lockUntil = Date.now() + 700;
        setActive(link);
      });
    });

    window.addEventListener('scroll', () => {
      if (scrollTicking) return;
      scrollTicking = true;
      requestAnimationFrame(() => {
        updateActive();
        scrollTicking = false;
      });
    }, { passive: true });

    window.addEventListener('resize', () => {
      buildSectionsMap();
      updateActive();
    });

    buildSectionsMap();
    updateActive();
  }

  /** 8.2 页脚站点运行计时器（与 haonp.top 页脚保持一致的起始时间） */
  function initSiteTimer() {
    const START_DATE = new Date(2026, 11, 25, 0, 0, 0);
    const fields = {
      days: $('#days'),
      hours: $('#hours'),
      minutes: $('#minutes'),
      seconds: $('#seconds'),
    };
    if (Object.values(fields).some((el) => !el)) return;

    const pad = (v) => String(v).padStart(2, '0');

    function update() {
      const diff = Math.max(0, Date.now() - START_DATE.getTime());
      const oneDay = 24 * 60 * 60 * 1000;
      const oneHour = 60 * 60 * 1000;
      const oneMinute = 60 * 1000;
      fields.days.textContent = String(Math.floor(diff / oneDay));
      fields.hours.textContent = pad(Math.floor((diff % oneDay) / oneHour));
      fields.minutes.textContent = pad(Math.floor((diff % oneHour) / oneMinute));
      fields.seconds.textContent = pad(Math.floor((diff % oneMinute) / 1000));
    }

    update();
    window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) update();
    });
  }

  /* ==========================================================================
   * 11. 初始化
   * ======================================================================== */
  function init() {
    initTabs();
    initI4();
    initCydia();
    initTss();
    initConvert();
    initPatch();
    initNavHighlight();
    initSiteTimer();
    checkGateway();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
