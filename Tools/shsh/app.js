
/* =============================================================================
 * SHSH 查询工具 · 前端交互脚本
 * -----------------------------------------------------------------------------
 * 模块：
 *   1. 通用工具（提示、剪贴板、下载、按钮状态）
 *   2. ECID 解析与进制换算
 *   3. 接口请求与网关自检
 *   4. 标签页切换
 *   5. 爱思 SHSH2 查询（列表 / generator / 单文件下载 / 批量 ZIP）
 *   6. SHSH 上传（解析 SHSH 并上传到爱思）
 *   7. Cydia SHSH 查询（列表 / 下载）
 *   8. TSS Saver 查询（存档地址 / 打开 / 复制 / 下载 ZIP）
 *   9. SHSH 修补（本地 BUID 清单）
 *   10. ECID 进制转换（Hex ↔ Dec）
 *   11. 页面交互（导航高亮、页脚计时器）
 *   12. 初始化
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
        <div><strong>接口网关不可用</strong>：未检测到 <code>api.php</code> 的正常响应。爱思 / Cydia 查询、SHSH 上传与存档检测需要把 <code>api.php</code> 与 <code>index.html</code> 放在同一目录并启用 PHP；SHSH 修补、TSS 存档地址生成与 ECID 转换不受影响，可直接使用。</div>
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
   * 6. SHSH 上传（解析 SHSH 设备信息并上传到爱思服务器）
   * --------------------------------------------------------------------------
   * 设备表 SHSH_DEVICES 与 SHSH 解析逻辑来自 jjr.one/i4tool/shsh 页面的
   * devices.js / shsh.js，已合并改写；上传由 api.php?act=shsh_upload 转发。
   * ======================================================================== */

  const SHSH_DEVICES = [
	["iPhone1,1","m68ap","0x00","0x8900","iPhone 2G","S5L8900"],
	["iPhone1,2","n82ap","0x04","0x8900","iPhone 3G","S5L8900"],
	["iPhone2,1","n88ap","0x00","0x8920","iPhone 3Gs","A4"],
	["iPhone3,1","n90ap","0x00","0x8930","iPhone 4 (GSM)","A4"],
	["iPhone3,2","n90bap","0x04","0x8930","iPhone 4 (GSM) R2 2012","A4"],
	["iPhone3,3","n92ap","0x06","0x8930","iPhone 4 (CDMA)","A4"],
	["iPhone4,1","n94ap","0x08","0x8940","iPhone 4s","A5"],
	["iPhone5,1","n41ap","0x00","0x8950","iPhone 5 (GSM)","A6"],
	["iPhone5,2","n42ap","0x02","0x8950","iPhone 5 (Global)","A6"],
	["iPhone5,3","n48ap","0x0a","0x8950","iPhone 5c (GSM)","A6"],
	["iPhone5,4","n49ap","0x0e","0x8950","iPhone 5c (Global)","A6"],
	["iPhone6,1","n51ap","0x00","0x8960","iPhone 5s (GSM)","A7"],
	["iPhone6,2","n53ap","0x02","0x8960","iPhone 5s (Global)","A7"],
	["iPhone7,1","n56ap","0x04","0x7000","iPhone 6 Plus","A8"],
	["iPhone7,2","n61ap","0x06","0x7000","iPhone 6","A8"],
	["iPhone8,1","n71ap","0x04","0x8000","iPhone 6s","A9"],
	["iPhone8,1","n71map","0x04","0x8003","iPhone 6s","A9"],
	["iPhone8,2","n66ap","0x06","0x8000","iPhone 6s Plus","A9"],
	["iPhone8,2","n66map","0x06","0x8003","iPhone 6s Plus","A9"],
	["iPhone8,4","n69ap","0x02","0x8003","iPhone SE (1st gen)","A9"],
	["iPhone8,4","n69uap","0x02","0x8000","iPhone SE (1st gen)","A9"],
	["iPhone9,1","d10ap","0x08","0x8010","iPhone 7 (Global)","A10"],
	["iPhone9,2","d11ap","0x0a","0x8010","iPhone 7 Plus (Global)","A10"],
	["iPhone9,3","d101ap","0x0c","0x8010","iPhone 7 (GSM)","A10"],
	["iPhone9,4","d111ap","0x0e","0x8010","iPhone 7 Plus (GSM)","A10"],
	["iPhone10,1","d20ap","0x02","0x8015","iPhone 8 (Global)","A11"],
	["iPhone10,2","d21ap","0x04","0x8015","iPhone 8 Plus (Global)","A11"],
	["iPhone10,3","d22ap","0x06","0x8015","iPhone X (Global)","A11"],
	["iPhone10,4","d201ap","0x0a","0x8015","iPhone 8 (GSM)","A11"],
	["iPhone10,5","d211ap","0x0c","0x8015","iPhone 8 Plus (GSM)","A11"],
	["iPhone10,6","d221ap","0x0e","0x8015","iPhone X (GSM)","A11"],
	["iPhone11,2","d321ap","0x0e","0x8020","iPhone XS","A12"],
	["iPhone11,4","d331ap","0x0a","0x8020","iPhone XS Max (China)","A12"],
	["iPhone11,6","d331pap","0x1a","0x8020","iPhone XS Max","A12"],
	["iPhone11,8","n841ap","0x0c","0x8020","iPhone XR","A12"],
	["iPhone12,1","n104ap","0x04","0x8030","iPhone 11","A13"],
	["iPhone12,3","d421ap","0x06","0x8030","iPhone 11 Pro","A13"],
	["iPhone12,5","d431ap","0x02","0x8030","iPhone 11 Pro Max","A13"],
	["iPhone12,8","d79ap","0x10","0x8030","iPhone SE (2nd gen)","A13"],
	["iPhone13,1","d52gap","0x0A","0x8101","iPhone 12 mini","A14"],
	["iPhone13,2","d53gap","0x0C","0x8101","iPhone 12","A14"],
	["iPhone13,3","d53pap","0x0E","0x8101","iPhone 12 Pro","A14"],
	["iPhone13,4","d54pap","0x08","0x8101","iPhone 12 Pro Max","A14"],
	["iPhone14,2","d63ap","0x0C","0x8110","iPhone 13 Pro","A15"],
	["iPhone14,3","d64ap","0x0E","0x8110","iPhone 13 Pro Max","A15"],
	["iPhone14,4","d16ap","0x08","0x8110","iPhone 13 mini","A15"],
	["iPhone14,5","d17ap","0x0A","0x8110","iPhone 13","A15"],
	["iPhone14,6","d49ap","0x10","0x8110","iPhone SE (3rd gen)","A15"],
	["iPhone14,7","d27ap","0x18","0x8110","iPhone 14","A15"],
	["iPhone14,8","d28ap","0x1A","0x8110","iPhone 14 Plus","A15"],
	["iPhone15,2","d73ap","0x0C","0x8120","iPhone 14 Pro","A16"],
	["iPhone15,3","d74ap","0x0E","0x8120","iPhone 14 Pro Max","A16"],
	["iPhone15,4","d37ap","0x08","0x8120","iPhone 15","A16"],
	["iPhone15,5","d38ap","0x0A","0x8120","iPhone 15 Plus","A16"],
	["iPhone16,1","d83ap","0x04","0x8130","iPhone 15 Pro","A17 Pro"],
	["iPhone16,2","d84ap","0x06","0x8130","iPhone 15 Pro Max","A17 Pro"],
	["iPhone17,1","d93ap","0x0C","0x8140","iPhone 16 Pro","A18"],
	["iPhone17,2","d94ap","0x0E","0x8140","iPhone 16 Pro Max","A18"],
	["iPhone17,3","d47ap","0x08","0x8140","iPhone 16","A18"],
	["iPhone17,4","d48ap","0x0A","0x8140","iPhone 16 Plus","A18"],
	["iPhone17,5","v59ap","0x04","0x8140","iPhone 16e","A18"],
	["iPhone18,1","v53ap","0x0C","0x8150","iPhone 17 Pro","A19"],
	["iPhone18,2","v54ap","0x0E","0x8150","iPhone 17 Pro Max","A19"],
	["iPhone18,3","v57ap","0x08","0x8150","iPhone 17","A19"],
	["iPhone18,4","d23ap","0x0A","0x8150","iPhone Air","A19"],
	["iPhone18,5","v159ap","0x16","0x8150","iPhone 17e","A19"],
	["iPod1,1","n45ap","0x02","0x8900","iPod Touch (1st gen)","S5L8900"],
	["iPod2,1","n72ap","0x00","0x8720","iPod Touch (2nd gen)","S5L8720"],
	["iPod3,1","n18ap","0x02","0x8922","iPod Touch (3rd gen)","S5L8922"],
	["iPod4,1","n81ap","0x08","0x8930","iPod Touch (4th gen)","A4"],
	["iPod5,1","n78ap","0x00","0x8942","iPod Touch (5th gen)","A5"],
	["iPod7,1","n102ap","0x10","0x7000","iPod Touch (6th gen)","A8"],
	["iPod9,1","n112ap","0x16","0x8010","iPod Touch (7th gen)","A10"],
	["iPad1,1","k48ap","0x02","0x8930","iPad","A4"],
	["iPad2,1","k93ap","0x04","0x8940","iPad 2 (WiFi)","A5"],
	["iPad2,2","k94ap","0x06","0x8940","iPad 2 (GSM)","A5"],
	["iPad2,3","k95ap","0x02","0x8940","iPad 2 (CDMA)","A5"],
	["iPad2,4","k93aap","0x06","0x8942","iPad 2 (WiFi) R2 2012","A5"],
	["iPad2,5","p105ap","0x0a","0x8942","iPad mini (WiFi)","A5"],
	["iPad2,6","p106ap","0x0c","0x8942","iPad mini (GSM)","A5"],
	["iPad2,7","p107ap","0x0e","0x8942","iPad mini (Global)","A5"],
	["iPad3,1","j1ap","0x00","0x8945","iPad (3rd gen, WiFi)","A5X"],
	["iPad3,2","j2ap","0x02","0x8945","iPad (3rd gen, CDMA)","A5X"],
	["iPad3,3","j2aap","0x04","0x8945","iPad (3rd gen, GSM)","A5X"],
	["iPad3,4","p101ap","0x00","0x8955","iPad (4th gen, WiFi)","A6X"],
	["iPad3,5","p102ap","0x02","0x8955","iPad (4th gen, GSM)","A6X"],
	["iPad3,6","p103ap","0x04","0x8955","iPad (4th gen, Global)","A6X"],
	["iPad4,1","j71ap","0x10","0x8960","iPad Air (WiFi)","A7"],
	["iPad4,2","j72ap","0x12","0x8960","iPad Air (Cellular)","A7"],
	["iPad4,3","j73ap","0x14","0x8960","iPad Air (China)","A7"],
	["iPad4,4","j85ap","0x0a","0x8960","iPad mini 2 (WiFi)","A7"],
	["iPad4,5","j86ap","0x0c","0x8960","iPad mini 2 (Cellular)","A7"],
	["iPad4,6","j87ap","0x0e","0x8960","iPad mini 2 (China)","A7"],
	["iPad4,7","j85map","0x32","0x8960","iPad mini 3 (WiFi)","A7"],
	["iPad4,8","j86map","0x34","0x8960","iPad mini 3 (Cellular)","A7"],
	["iPad4,9","j87map","0x36","0x8960","iPad mini 3 (China)","A7"],
	["iPad5,1","j96ap","0x08","0x7000","iPad mini 4 (WiFi)","A8"],
	["iPad5,2","j97ap","0x0A","0x7000","iPad mini 4 (Cellular)","A8"],
	["iPad5,3","j81ap","0x06","0x7001","iPad Air 2 (WiFi)","A8X"],
	["iPad5,4","j82ap","0x02","0x7001","iPad Air 2 (Cellular)","A8X"],
	["iPad6,3","j127ap","0x08","0x8001","iPad Pro 9.7-inch (WiFi)","A9X"],
	["iPad6,4","j128ap","0x0a","0x8001","iPad Pro 9.7-inch (Cellular)","A9X"],
	["iPad6,7","j98aap","0x10","0x8001","iPad Pro 12.9-inch (1st gen, WiFi)","A9X"],
	["iPad6,8","j99aap","0x12","0x8001","iPad Pro 12.9-inch (1st gen, Cellular)","A9X"],
	["iPad6,11","j71sap","0x10","0x8000","iPad (5th gen, WiFi)","A9"],
	["iPad6,11","j71tap","0x10","0x8003","iPad (5th gen, WiFi)","A9"],
	["iPad6,12","j72sap","0x12","0x8000","iPad (5th gen, Cellular)","A9"],
	["iPad6,12","j72tap","0x12","0x8003","iPad (5th gen, Cellular)","A9"],
	["iPad7,1","j120ap","0x0C","0x8011","iPad Pro 12.9-inch (2nd gen, WiFi)","A10X"],
	["iPad7,2","j121ap","0x0E","0x8011","iPad Pro 12.9-inch (2nd gen, Cellular)","A10X"],
	["iPad7,3","j207ap","0x04","0x8011","iPad Pro 10.5-inch (WiFi)","A10X"],
	["iPad7,4","j208ap","0x06","0x8011","iPad Pro 10.5-inch (Cellular)","A10X"],
	["iPad7,5","j71bap","0x18","0x8010","iPad (6th gen, WiFi)","A10"],
	["iPad7,6","j72bap","0x1A","0x8010","iPad (6th gen, Cellular)","A10"],
	["iPad7,11","j171ap","0x1C","0x8010","iPad (7th gen, WiFi)","A10"],
	["iPad7,12","j172ap","0x1E","0x8010","iPad (7th gen, Cellular)","A10"],
	["iPad8,1","j317ap","0x0C","0x8027","iPad Pro 11-inch (1st gen, WiFi)","A12X/A12Z"],
	["iPad8,2","j317xap","0x1C","0x8027","iPad Pro 11-inch (1st gen, WiFi, 1TB)","A12X/A12Z"],
	["iPad8,3","j318ap","0x0E","0x8027","iPad Pro 11-inch (1st gen, Cellular)","A12X/A12Z"],
	["iPad8,4","j318xap","0x1E","0x8027","iPad Pro 11-inch (1st gen, Cellular, 1TB)","A12X/A12Z"],
	["iPad8,5","j320ap","0x08","0x8027","iPad Pro 12.9-inch (3rd gen, WiFi)","A12X/A12Z"],
	["iPad8,6","j320xap","0x18","0x8027","iPad Pro 12.9-inch (3rd gen, WiFi, 1TB)","A12X/A12Z"],
	["iPad8,7","j321ap","0x0A","0x8027","iPad Pro 12.9-inch (3rd gen, Cellular)","A12X/A12Z"],
	["iPad8,8","j321xap","0x1A","0x8027","iPad Pro 12.9-inch (3rd gen, Cellular, 1TB)","A12X/A12Z"],
	["iPad8,9","j417ap","0x3C","0x8027","iPad Pro 11-inch (2nd gen, WiFi)","A12X/A12Z"],
	["iPad8,10","j418ap","0x3E","0x8027","iPad Pro 11-inch (2nd gen, Cellular)","A12X/A12Z"],
	["iPad8,11","j420ap","0x38","0x8027","iPad Pro 12.9-inch (4th gen, WiFi)","A12X/A12Z"],
	["iPad8,12","j421ap","0x3A","0x8027","iPad Pro 12.9-inch (4th gen, Cellular)","A12X/A12Z"],
	["iPad11,1","j210ap","0x14","0x8020","iPad mini (5th gen, WiFi)","A12"],
	["iPad11,2","j211ap","0x16","0x8020","iPad mini (5th gen, Cellular)","A12"],
	["iPad11,3","j217ap","0x1C","0x8020","iPad Air (3rd gen, WiFi)","A12"],
	["iPad11,4","j218ap","0x1E","0x8020","iPad Air (3rd gen, Cellular)","A12"],
	["iPad11,6","j171aap","0x24","0x8020","iPad (8th gen, WiFi)","A12"],
	["iPad11,7","j172aap","0x26","0x8020","iPad (8th gen, Cellular)","A12"],
	["iPad12,1","j181ap","0x18","0x8030","iPad (9th gen, WiFi)","A13"],
	["iPad12,2","j182ap","0x1A","0x8030","iPad (9th gen, Cellular)","A13"],
	["iPad13,1","j307ap","0x04","0x8101","iPad Air (4th gen, WiFi)","A14"],
	["iPad13,2","j308ap","0x06","0x8101","iPad Air (4th gen, Cellular)","A14"],
	["iPad13,4","j517ap","0x08","0x8103","iPad Pro 11-inch (3rd gen, WiFi)","M1"],
	["iPad13,5","j517xap","0x0A","0x8103","iPad Pro 11-inch (3rd gen, WiFi, 2TB)","M1"],
	["iPad13,6","j518ap","0x0C","0x8103","iPad Pro 11-inch (3rd gen, Cellular)","M1"],
	["iPad13,7","j518xap","0x0E","0x8103","iPad Pro 11-inch (3rd gen, Cellular, 2TB)","M1"],
	["iPad13,8","j522ap","0x18","0x8103","iPad Pro 12.9-inch (5th gen, WiFi)","M1"],
	["iPad13,9","j522xap","0x1A","0x8103","iPad Pro 12.9-inch (5th gen, WiFi, 2TB)","M1"],
	["iPad13,10","j523ap","0x1C","0x8103","iPad Pro 12.9-inch (5th gen, Cellular)","M1"],
	["iPad13,11","j523xap","0x1E","0x8103","iPad Pro 12.9-inch (5th gen, Cellular, 2TB)","M1"],
	["iPad13,16","j407ap","0x10","0x8103","iPad Air (5th gen, WiFi)","M1"],
	["iPad13,17","j408ap","0x12","0x8103","iPad Air (5th gen, Cellular)","M1"],
	["iPad13,18","j271ap","0x14","0x8101","iPad (10th gen, WiFi)","A14"],
	["iPad13,19","j272ap","0x16","0x8101","iPad (10th gen, Cellular)","A14"],
	["iPad14,1","j310ap","0x04","0x8110","iPad mini (6th gen, WiFi)","A15"],
	["iPad14,2","j311ap","0x06","0x8110","iPad mini (6th gen, Cellular)","A15"],
	["iPad14,3","j617ap","0x08","0x8112","iPad Pro 11-inch (4th gen, WiFi)","M2"],
	["iPad14,4","j618ap","0x0A","0x8112","iPad Pro 11-inch (4th gen, Cellular)","M2"],
	["iPad14,5","j620ap","0x0C","0x8112","iPad Pro 12.9-inch (6th gen, WiFi)","M2"],
	["iPad14,6","j621ap","0x0E","0x8112","iPad Pro 12.9-inch (6th gen, Cellular)","M2"],
	["iPad14,8","j507ap","0x10","0x8112","iPad Air 11-inch (M2, WiFi)","M2"],
	["iPad14,9","j508ap","0x12","0x8112","iPad Air 11-inch (M2, Cellular)","M2"],
	["iPad14,10","j537ap","0x14","0x8112","iPad Air 13-inch (M2, WiFi)","M2"],
	["iPad14,11","j538ap","0x16","0x8112","iPad Air 13-inch (M2, Cellular)","M2"],
	["iPad15,3","j607ap","0x08","0x8122","iPad Air 11-inch (M3, WiFi)","M3"],
	["iPad15,4","j608ap","0x0A","0x8122","iPad Air 11-inch (M3, Cellular)","M3"],
	["iPad15,5","j637ap","0x0C","0x8122","iPad Air 13-inch (M3, WiFi)","M3"],
	["iPad15,6","j638ap","0x0E","0x8122","iPad Air 13-inch (M3, Cellular)","M3"],
	["iPad15,7","j481ap","0x10","0x8120","iPad (A16, WiFi)","A16"],
	["iPad15,8","j482ap","0x12","0x8120","iPad (A16, Cellular)","A16"],
	["iPad16,1","j410ap","0x08","0x8130","iPad mini (A17 Pro, WiFi)","A17 Pro"],
	["iPad16,2","j411ap","0x0A","0x8130","iPad mini (A17 Pro, Cellular)","A17 Pro"],
	["iPad16,3","j717ap","0x08","0x8132","iPad Pro 11-inch (M4, WiFi)","M4"],
	["iPad16,4","j718ap","0x0A","0x8132","iPad Pro 11-inch (M4, Cellular)","M4"],
	["iPad16,5","j720ap","0x0C","0x8132","iPad Pro 13-inch (M4, WiFi)","M4"],
	["iPad16,6","j721ap","0x0E","0x8132","iPad Pro 13-inch (M4, Cellular)","M4"],
	["iPad16,8","j707ap","0x10","0x8132","iPad Air 11-inch (M4, Wi-Fi)","M4"],
	["iPad16,9","j708ap","0x12","0x8132","iPad Air 11-inch (M4, Cellular)","M4"],
	["iPad16,10","j737ap","0x14","0x8132","iPad Air 13-inch (M4, Wi-Fi)","M4"],
	["iPad16,11","j738ap","0x16","0x8132","iPad Air 13-inch (M4, Cellular)","M4"],
	["iPad17,1","j817ap","0x08","0x8142","iPad Pro 11-inch (M5, WiFi)","M5"],
	["iPad17,2","j818ap","0x0A","0x8142","iPad Pro 11-inch (M5, Cellular)","M5"],
	["iPad17,3","j820ap","0x0C","0x8142","iPad Pro 13-inch (M5, WiFi)","M5"],
	["iPad17,4","j821ap","0x0E","0x8142","iPad Pro 13-inch (M5, Cellular)","M5"],
	["iPhone99,11","vresearch101ap","0x90","0xFE01","iPhone 99,11",null]
  ];

  const UPLOAD_MAX_SIZE = 25 * 1024 * 1024;
  const UPLOAD_MODEL_RE = /^[A-Za-z]{3,10}\d+,\d{1,2}$/;
  const uploadState = { file: null, info: null, busy: false };

  /** 字节数组转字符串（分块，避免大文件栈溢出） */
  function shshBytesToString(u8, start = 0, end = u8.length) {
    let out = '';
    for (let i = start; i < end; i += 8192) {
      out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 8192, end)));
    }
    return out;
  }

  function shshHexOf(u8, start = 0, end = u8.length) {
    let out = '';
    for (let i = start; i < end; i++) out += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
    return out.toUpperCase();
  }

  function shshHexToDec(hex) {
    const h = String(hex).replace(/^0+/, '');
    return h ? BigInt('0x' + h).toString() : '0';
  }

  function shshB64ToBytes(b64) {
    const bin = atob(String(b64).replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function shshReadLE(u8) {
    let v = 0;
    for (let i = u8.length - 1; i >= 0; i--) v = (v << 8) | u8[i];
    return v;
  }

  function parseShshTlv(u8, off, depth) {
    if (off + 2 > u8.length || depth > 40) return null;
    const tagByte = u8[off];
    let tag = tagByte;
    let i = off + 1;
    if ((tagByte & 0x1f) === 0x1f) {
      tag = 0x1f;
      let b;
      do {
        if (i >= u8.length) return null;
        b = u8[i++];
        tag = (tag << 7) | (b & 0x7f);
      } while (b & 0x80);
    }
    if (i >= u8.length) return null;
    let len = u8[i++];
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n > 4 || i + n > u8.length) return null;
      len = 0;
      for (let k = 0; k < n; k++) len = (len << 8) | u8[i++];
    }
    const end = i + len;
    if (end > u8.length) return null;
    const node = { tag, tagByte, len, valueStart: i, next: end };
    if (tagByte & 0x20) {
      node.children = [];
      let p = i;
      while (p < end) {
        const child = parseShshTlv(u8, p, depth + 1);
        if (!child) break;
        node.children.push(child);
        p = child.next;
      }
    } else {
      node.value = u8.subarray(i, end);
    }
    return node;
  }

  function parseShshOldDer(u8) {
    if (!u8 || u8[0] !== 0x30) return null;
    const root = parseShshTlv(u8, 0, 0);
    if (!root || !root.children) return null;

    const out = {};
    const hashes = [];

    (function walk(node) {
      if (!node) return;
      if (node.tag === 0x81 && node.value) {
        let rev = '';
        for (let k = node.value.length - 1; k >= 0; k--) rev += (node.value[k] < 16 ? '0' : '') + node.value[k].toString(16);
        out.ecid = shshHexToDec(rev);
        out.ecidHex = rev.toUpperCase();
      } else if (node.tag === 0x82 && node.value) {
        out.cpid = shshReadLE(node.value);
      } else if (node.tag === 0x83 && node.value) {
        out.bord = shshReadLE(node.value);
      } else if (node.tag === 0x84 && node.value) {
        out.sdom = node.value[0];
      } else if (node.tag === 0x86 && node.value) {
        out.iboot = shshBytesToString(node.value).replace(/[^\x20-\x7e]/g, '');
      } else if (node.tag >= 0x87 && node.tag <= 0xb7 && node.len === 20) {
        hashes.push(shshHexOf(node.value));
      }
      if (node.children) node.children.forEach(walk);
    })(root);

    if (out.ecid === undefined && out.cpid === undefined) return null;
    out.hashes = hashes;
    return out;
  }

  function shshPlistData(xml, key) {
    const re = new RegExp('<key>' + key + '</key>\\s*<data>\\s*([\\s\\S]*?)<\\/data>');
    const m = xml.match(re);
    return m ? shshB64ToBytes(m[1]) : null;
  }

  function shshPlistText(xml, key) {
    const re = new RegExp('<key>' + key + '</key>\\s*<(?:string|integer)>([^<]*)</(?:string|integer)>');
    const m = xml.match(re);
    return m ? m[1].trim() : null;
  }

  function parseShshIm4m(u8) {
    const out = { length: u8.length };
    let mi = -1;
    for (let i = 0; i < u8.length - 4; i++) {
      if (u8[i] === 0x49 && u8[i + 1] === 0x4d && u8[i + 2] === 0x34 && u8[i + 3] === 0x4d) { mi = i; break; }
    }
    if (mi !== -1) { out.magic = 'IM4M'; out.im4mOffset = mi - 4; }
    else out.magic = shshBytesToString(u8, 0, 4) || '?';

    const entries = [];
    const comps = [];
    let off = 0;
    const scanStart = mi !== -1 ? mi - 4 : 0;
    while (off < u8.length) {
      let p = -1;
      for (let j = off; j < u8.length - 1; j++) {
        if (u8[j] === 0x16 && u8[j + 1] === 0x04) { p = j; break; }
      }
      if (p === -1) break;
      if (p < scanStart) { off = p + 2; continue; }
      if (p > scanStart + 3700) break;
      if (p + 8 > u8.length) break;
      const name = shshBytesToString(u8, p + 2, p + 6);
      const typ = u8[p + 6];
      if (typ === 0x02) {
        const vlen = u8[p + 7];
        if (p + 8 + vlen > u8.length) break;
        const hex = shshHexOf(u8.subarray(p + 8, p + 8 + vlen));
        entries.push({ name, hex, dec: shshHexToDec(hex) });
        off = p + 8 + vlen;
      } else if (typ === 0x31 && /^[A-Za-z0-9]+$/.test(name)) {
        const vlen = u8[p + 7];
        comps.push({ name, len: vlen });
        off = p + 8;
      } else if (name === 'DGST' && typ === 0x04) {
        const vlen = u8[p + 7];
        if ((vlen === 0x14 || vlen === 0x20) && p + 8 + vlen <= u8.length) {
          const hx = shshHexOf(u8.subarray(p + 8, p + 8 + vlen));
          for (let c = comps.length - 1; c >= 0; c--) {
            if (comps[c].dgst === undefined) { comps[c].dgst = hx; break; }
          }
          off = p + 8 + vlen;
        } else off = p + 5;
      } else off = p + 5;
    }
    out.entries = entries;
    out.comps = comps.filter((c) => c.name !== 'DGST');
    for (const e of entries) {
      if (e.name === 'ECID') { out.ecid = e.dec; out.ecidHex = e.hex; }
      else if (e.name === 'CHIP') out.cpid = parseInt(e.dec, 10);
      else if (e.name === 'BORD' || e.name === 'BDID') out.bord = parseInt(e.dec, 10);
      else if (e.name === 'SDOM') out.sdom = parseInt(e.dec, 10);
      else if (e.name === 'PROD' || e.name === 'CEPO') out.prod = parseInt(e.dec, 10);
    }
    return out;
  }

  function lookupShshDevice(cpid, bord) {
    for (const d of SHSH_DEVICES) {
      if (parseInt(d[2], 16) === bord && parseInt(d[3], 16) === cpid) {
        return { product_type: d[0], hardware_model: d[1], name: d[4], soc: d[5] || null };
      }
    }
    return null;
  }

  function parseShshFile(u8) {
    const head = shshBytesToString(u8, 0, Math.min(512, u8.length));
    const isPlist = head.includes('<plist') || head.includes('<?xml');
    let info = null;

    if (isPlist) {
      const xml = shshBytesToString(u8);
      if (xml.includes('ApImg4Ticket')) {
        const der = shshPlistData(xml, 'ApImg4Ticket');
        if (!der) return null;
        info = { format: '64位', extra: {}, im4m: parseShshIm4m(der) };
      } else {
        const der = shshPlistData(xml, 'APTicket');
        if (!der) return null;
        const core = parseShshOldDer(der);
        if (!core) return null;
        info = { format: '32位', ...core };
      }
      info.generator = shshPlistText(xml, 'generator');
      info.productVersion = shshPlistText(xml, 'productVersion');
      info.buildVersion = shshPlistText(xml, 'buildVersion');
      info.productType = shshPlistText(xml, 'productType');
      const topEcid = shshPlistText(xml, 'ecid') || shshPlistText(xml, 'ApECID');
      if (info.ecid === undefined && topEcid && /^\d+$/.test(topEcid)) info.ecid = topEcid;
    } else if (u8[0] === 0x30) {
      const core = parseShshOldDer(u8);
      if (!core) return null;
      info = { format: '32位', ...core };
    } else {
      const txt = shshBytesToString(u8);
      if (/^[A-Za-z0-9+/=\s]+$/.test(txt)) {
        const core = parseShshOldDer(shshB64ToBytes(txt));
        if (core) info = { format: '32位', ...core };
      }
    }

    if (!info) return null;

    if (info.im4m) {
      const m = info.im4m;
      if (info.ecid === undefined && m.ecid !== undefined) info.ecid = m.ecid;
      if (info.ecidHex === undefined && m.ecidHex !== undefined) info.ecidHex = m.ecidHex;
      if (info.cpid === undefined && m.cpid !== undefined) info.cpid = m.cpid;
      if (info.bord === undefined && m.bord !== undefined) info.bord = m.bord;
      if (info.sdom === undefined && m.sdom !== undefined) info.sdom = m.sdom;
      if (info.prod === undefined && m.prod !== undefined) info.prod = m.prod;
    }

    if (info.ecid === undefined && info.cpid === undefined && !info.productType) return null;

    info.device = null;
    if (info.cpid !== undefined && info.bord !== undefined) {
      info.device = lookupShshDevice(info.cpid, info.bord);
    }
    if (!info.device && info.productType) {
      const d = SHSH_DEVICES.find((item) => item[0] === info.productType);
      if (d) info.device = { product_type: d[0], hardware_model: d[1], name: d[4], soc: d[5] || null };
    }
    return info;
  }

  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function normalizeUploadModel(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    const hit = SHSH_DEVICES.find((d) => d[0].toLowerCase() === value.toLowerCase());
    return hit ? hit[0] : value;
  }

  function uploadDetailHtml(info) {
    const rows = [];
    const row = (key, value) => rows.push(`<tr><th>${esc(key)}</th><td>${value}</td></tr>`);

    if (info.device) {
      row('设备', esc(info.device.name || '—'));
      row('型号', `<code>${esc(info.device.product_type)}</code>`);
      row('板型', `<code>${esc(info.device.hardware_model)}</code>`);
    } else if (info.productType) {
      row('型号', `<code>${esc(info.productType)}</code>`);
    }
    row('格式', info.format === '32位' ? '32 位' : '64 位');
    if (info.ecid !== undefined) {
      row('ECID', esc(info.ecid));
      if (info.ecidHex) row('ECID (Hex)', `<code>0x${esc(String(info.ecidHex).replace(/^0x/i, '').replace(/^0+(?=[0-9A-Fa-f])/, ''))}</code>`);
    }
    if (info.cpid !== undefined) {
      row('CPID', `<code>0x${Number(info.cpid).toString(16).toUpperCase()}</code>`);
      if (info.device && info.device.soc) row('SoC', esc(info.device.soc));
    }
    if (info.bord !== undefined) row('BORD', `<code>0x${Number(info.bord).toString(16).toUpperCase()}</code>`);
    if (info.sdom !== undefined) row('SDOM', esc(info.sdom));
    if (info.prod !== undefined) row('PROD', esc(info.prod));
    if (info.iboot) row('iBoot', `<code>${esc(info.iboot)}</code>`);
    if (info.generator) row('Generator', `<code>${esc(info.generator)}</code>`);
    if (info.productVersion) row('版本', esc(info.productVersion));
    if (info.buildVersion) row('Build', `<code>${esc(info.buildVersion)}</code>`);

    let html = `<table class="upload-info-table"><tbody>${rows.join('')}</tbody></table>`;

    if (info.hashes && info.hashes.length) {
      const list = info.hashes.map((h) => `<div class="upload-comp-row single"><span class="ch">${esc(h)}</span></div>`).join('');
      html += `<div class="upload-detail-section"><h4>SHA1 摘要 — ${info.hashes.length} 条</h4>${list}</div>`;
    }
    if (info.im4m && info.im4m.comps && info.im4m.comps.length) {
      const comps = info.im4m.comps;
      const withDgst = comps.filter((c) => c.dgst).length;
      const list = comps.map((c) => `<div class="upload-comp-row"><span class="cn">${esc(c.name)}</span><span class="ch">${c.dgst ? esc(c.dgst) : '—'}</span></div>`).join('');
      html += `<div class="upload-detail-section"><h4>IM4M — ${comps.length} 组件，${withDgst} DGST</h4>${list}</div>`;
    }
    return html;
  }

  function initUpload() {
    const form = $('#uploadForm');
    if (!form) return;

    const fileInput = $('#uploadFile');
    const uploadArea = $('#uploadArea');
    const fileNameEl = $('#uploadFileName');
    const ecidInput = $('#uploadEcid');
    const modelInput = $('#uploadModel');
    const iosInput = $('#uploadIos');
    const buildInput = $('#uploadBuild');
    const submitBtn = $('#uploadSubmit');
    const resetBtn = $('#uploadReset');
    const resultBox = $('#uploadResult');
    const detailWrap = $('#uploadDetailWrap');
    const detailBox = $('#uploadDetail');
    const datalist = $('#uploadModelList');

    if (datalist) {
      const seen = new Set();
      datalist.innerHTML = SHSH_DEVICES.map((d) => {
        if (seen.has(d[0])) return '';
        seen.add(d[0]);
        return `<option value="${esc(d[0])}">${esc(d[4])}</option>`;
      }).join('');
    }

    const idleResult = () => placeholderHtml('选择 SHSH 文件并核对设备信息后，点击「上传到爱思」');
    resultBox.innerHTML = idleResult();

    function checkReady() {
      const ready = !!(uploadState.file
        && ecidInput.value.trim()
        && modelInput.value.trim()
        && iosInput.value.trim()
        && buildInput.value.trim());
      submitBtn.disabled = uploadState.busy || !ready;
    }

    function setFile(file) {
      uploadState.file = file || null;
      const icon = uploadArea.querySelector('i');
      if (file) {
        fileNameEl.textContent = `${file.name} · ${formatFileSize(file.size)}`;
        uploadArea.classList.add('has-file');
        if (icon) icon.className = 'fa-solid fa-file-code';
      } else {
        fileNameEl.textContent = '点击选择或拖拽 SHSH 文件';
        uploadArea.classList.remove('has-file');
        if (icon) icon.className = 'fa-solid fa-cloud-arrow-up';
      }
      checkReady();
    }

    function clearParsedFields() {
      ecidInput.value = '';
      modelInput.value = '';
      iosInput.value = '';
      buildInput.value = '';
      uploadState.info = null;
      detailWrap.hidden = true;
      detailWrap.open = false;
      detailBox.innerHTML = '';
    }

    async function handleFile(file) {
      if (!file) return;
      if (!file.size) {
        toast('SHSH 文件为空', 'error');
        return;
      }
      if (file.size > UPLOAD_MAX_SIZE) {
        toast('SHSH 文件过大（上限 25 MB）', 'error');
        return;
      }
      if (uploadState.busy) return;

      uploadState.file = file;
      setFile(file);
      clearParsedFields();
      resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-spinner fa-spin"></i>
        <div>正在解析 SHSH 文件…</div></div>`;

      let info = null;
      try {
        const buffer = await file.arrayBuffer();
        if (uploadState.file !== file) return;
        info = parseShshFile(new Uint8Array(buffer));
      } catch (_) {
        info = null;
      }
      if (uploadState.file !== file) return;

      uploadState.info = info;
      if (info) {
        if (info.ecid !== undefined) ecidInput.value = String(info.ecid);
        const model = info.device ? info.device.product_type : info.productType;
        if (model) modelInput.value = model;
        if (info.productVersion) iosInput.value = info.productVersion;
        if (info.buildVersion) buildInput.value = info.buildVersion;
        detailBox.innerHTML = uploadDetailHtml(info);
        detailWrap.hidden = false;
        detailWrap.open = true;

        if (iosInput.value.trim() && buildInput.value.trim()) {
          resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
            <div>已解析 SHSH 文件，请核对 ECID、型号、iOS 版本与 Build 后上传。</div></div>`;
        } else {
          resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
            <div>已解析 SHSH 文件，请手动补全 <strong>iOS 版本</strong> 和 <strong>Build 编译号</strong> 后上传。</div></div>`;
        }
      } else {
        resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
          <div>未能从该文件解析出设备信息，请手动填写 ECID、型号、iOS 版本与 Build 后再上传。</div></div>`;
      }
      checkReady();
    }

    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (file) handleFile(file);
    });

    ['dragenter', 'dragover'].forEach((type) => {
      uploadArea.addEventListener(type, (e) => {
        e.preventDefault();
        uploadArea.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((type) => {
      uploadArea.addEventListener(type, (e) => {
        e.preventDefault();
        uploadArea.classList.remove('is-dragover');
      });
    });
    uploadArea.addEventListener('drop', (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    [ecidInput, modelInput, iosInput, buildInput].forEach((input) => {
      input.addEventListener('input', () => {
        if (input === buildInput) {
          const pos = input.selectionStart;
          input.value = input.value.toUpperCase();
          if (pos != null) input.setSelectionRange(pos, pos);
        }
        if (!uploadState.busy && resultBox.querySelector('.notice.success, .notice.error')) {
          resultBox.innerHTML = idleResult();
        }
        checkReady();
      });
    });

    resetBtn.addEventListener('click', () => {
      if (uploadState.busy) return;
      fileInput.value = '';
      clearParsedFields();
      uploadState.file = null;
      setFile(null);
      resultBox.innerHTML = idleResult();
    });

    resultBox.addEventListener('click', (e) => {
      const link = e.target.closest('[data-upload-goto]');
      if (!link) return;
      activateTab('i4');
      const i4Ecid = $('#i4Ecid');
      const i4Model = $('#i4Model');
      if (i4Ecid) i4Ecid.value = ecidInput.value.trim();
      if (i4Model) {
        const model = normalizeUploadModel(modelInput.value);
        if ($$('option', i4Model).some((opt) => opt.value === model)) i4Model.value = model;
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (uploadState.busy) return;

      const file = uploadState.file;
      if (!file) {
        toast('请选择 SHSH 文件', 'error');
        return;
      }
      const ecid = cleanEcid(ecidInput.value);
      if (!ecid.ok) {
        toast(ecid.msg, 'error');
        ecidInput.focus();
        return;
      }
      const model = normalizeUploadModel(modelInput.value);
      if (!UPLOAD_MODEL_RE.test(model)) {
        toast('设备型号格式不正确，例如 iPhone8,2', 'error');
        modelInput.focus();
        return;
      }
      modelInput.value = model;

      let version = iosInput.value.trim().replace(/\s+/g, '');
      let build = buildInput.value.trim().toUpperCase().replace(/\s+/g, '');
      const combined = version.match(/^(\d{1,2}(?:\.\d{1,2}){1,2})[（(]([0-9A-Za-z]+)[)）]$/);
      if (combined) {
        version = combined[1];
        if (!build) build = combined[2].toUpperCase();
      }
      if (!/^\d{1,2}(\.\d{1,2}){1,2}$/.test(version)) {
        toast('iOS 版本格式不正确，例如 9.3.5 或 12.2', 'error');
        iosInput.focus();
        return;
      }
      if (!/^[0-9A-Za-z]{3,16}$/.test(build)) {
        toast('Build 编译号格式不正确，例如 13G36 或 16E227', 'error');
        buildInput.focus();
        return;
      }
      iosInput.value = version;
      buildInput.value = build;

      uploadState.busy = true;
      setBtnBusy(submitBtn, true, '上传中...');
      resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-spinner fa-spin"></i>
        <div><strong>正在上传到爱思服务器…</strong>${esc(model)} · ${esc(version)}(${esc(build)})</div></div>`;

      try {
        const fd = new FormData();
        fd.append('shsh', file, file.name);
        fd.append('ecid', ecid.dec);
        fd.append('model', model);
        fd.append('ios', version);
        fd.append('build', build);

        let res;
        try {
          res = await fetch(`${API_URL}?act=shsh_upload`, { method: 'POST', body: fd, cache: 'no-store' });
        } catch (_) {
          const netErr = new Error(GATEWAY_HINT);
          netErr.code = 'GATEWAY_MISSING';
          throw netErr;
        }
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          const missErr = new Error(GATEWAY_HINT);
          missErr.code = 'GATEWAY_MISSING';
          throw missErr;
        }
        const data = await res.json();
        if (!data || !data.success) {
          throw new Error((data && data.message) || '上传失败，请检查设备信息后重试');
        }

        if (data.verified) {
          resultBox.innerHTML = `<div class="notice success"><i class="fa-solid fa-circle-check"></i>
            <div><strong>SHSH 上传成功！</strong>${esc(data.model)} ${esc(data.ios)} 已保存到爱思服务器，可在「查询工具 → 爱思 SHSH2」中按同一 ECID 查询确认。
            <div class="action-row">
              <a class="btn-primary btn-sm" href="#tools" data-upload-goto="i4">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><span>去查询</span>
              </a>
            </div></div></div>`;
        } else {
          resultBox.innerHTML = `<div class="notice info"><i class="fa-solid fa-circle-info"></i>
            <div><strong>已提交到爱思服务器，但暂未查到该版本。</strong>请确认 ECID、型号、iOS 版本（${esc(data.ios)}）与文件匹配，服务器入库也可能存在延迟。</div></div>`;
        }
        toast(data.verified ? 'SHSH 上传成功' : '已提交，但暂未查到该版本', data.verified ? 'success' : 'info');
      } catch (err) {
        resultBox.innerHTML = errorNotice(describeError(err));
      } finally {
        uploadState.busy = false;
        setBtnBusy(submitBtn, false);
        checkReady();
      }
    });

    checkReady();
  }

  /* ==========================================================================
   * 7. Cydia SHSH 查询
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
   * 8. TSS Saver 查询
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
   * 9. SHSH 修补（BUID 清单已本地化，不再请求 jjr.one）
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
   * 10. ECID 进制转换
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
   * 11. 页面交互：导航高亮、页脚计时器
   * ======================================================================== */

  /** 11.1 导航高亮（跟随滚动位置） */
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

  /** 11.2 页脚站点运行计时器（与 haonp.top 页脚保持一致的起始时间） */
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
   * 12. 初始化
   * ======================================================================== */
  function init() {
    initTabs();
    initI4();
    initCydia();
    initTss();
    initUpload();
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
