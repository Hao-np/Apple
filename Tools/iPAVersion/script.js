(function () {
  'use strict';

  const te = new TextDecoder('utf-8');
  const te16 = new TextDecoder('utf-16be');

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

  function u64le(bytes, o) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + o, 8);
    return Number(dv.getBigUint64(0, true));
  }

  function readUIntBE(dv, off, len) {
    if (len === 8) {
      const hi = dv.getUint32(off, false);
      const lo = dv.getUint32(off + 4, false);
      return hi * 4294967296 + lo;
    }
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 256 + dv.getUint8(off + i);
    return v;
  }

  /* ---------- 版本号 ---------- */
  function parseVer(s) {
    if (s == null) return null;
    const m = String(s).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    return [+m[1], +(m[2] || 0), +(m[3] || 0)];
  }
  function cmpVer(a, b) {
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  }
  function formatVer(v) {
    if (!v) return '';
    return v[2] ? v[0] + '.' + v[1] + '.' + v[2] : v[0] + '.' + v[1];
  }
  /* 12 → 152（青绿），26 → 0（红） */
  function osHue(ver) {
    const v = Array.isArray(ver) ? ver : parseVer(ver);
    const major = v ? v[0] : 16;
    const t = Math.min(1, Math.max(0, (major - 12) / 14));
    return 152 - 152 * t;
  }
  function formatSize(n) {
    if (n == null) return '—';
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  /* ---------- ZIP（只读中央目录 + 单条目流式解压） ---------- */
  async function openZip(file) {
    const size = file.size;
    if (size < 22) throw new Error('文件太小，不是有效的 IPA');

    const tailLen = Math.min(size, 70000);
    const tail = new Uint8Array(await file.slice(size - tailLen).arrayBuffer());

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
        const cl = u16(tail, i + 20);
        if (i + 22 + cl === tail.length) { eocd = i; break; }
        if (eocd < 0) eocd = i;
      }
    }
    if (eocd < 0) throw new Error('没有找到 ZIP 目录，文件不是 IPA 或已损坏');

    let total = u16(tail, eocd + 10);
    let cdSize = u32(tail, eocd + 12);
    let cdOffset = u32(tail, eocd + 16);

    // ZIP64
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const loc = eocd - 20;
      if (loc >= 0 && u32(tail, loc) === 0x07064b50) {
        const zoff = u64le(tail, loc + 8);
        const z = new Uint8Array(await file.slice(zoff, zoff + 56).arrayBuffer());
        if (z.length === 56 && u32(z, 0) === 0x06064b50) {
          total = u64le(z, 32);
          cdSize = u64le(z, 40);
          cdOffset = u64le(z, 48);
        }
      }
    }
    if (!cdSize || cdOffset + cdSize > size) throw new Error('ZIP 目录超出文件范围');

    const cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const entries = [];
    const map = new Map();
    let p = 0;

    while (p + 46 <= cd.length) {
      if (u32(cd, p) !== 0x02014b50) break;
      const flags = u16(cd, p + 8);
      const method = u16(cd, p + 10);
      let csize = u32(cd, p + 20);
      let usize = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28);
      const extraLen = u16(cd, p + 30);
      const commentLen = u16(cd, p + 32);
      let lho = u32(cd, p + 42);
      if (p + 46 + nameLen > cd.length) break;
      const name = te.decode(cd.subarray(p + 46, p + 46 + nameLen));

      // ZIP64 extra field
      if (usize === 0xffffffff || csize === 0xffffffff || lho === 0xffffffff) {
        let q = p + 46 + nameLen;
        const endEx = q + extraLen;
        while (q + 4 <= endEx && q + 4 <= cd.length) {
          const id = u16(cd, q);
          const sz = u16(cd, q + 2);
          if (id === 0x0001) {
            let r = q + 4;
            if (usize === 0xffffffff) { usize = u64le(cd, r); r += 8; }
            if (csize === 0xffffffff) { csize = u64le(cd, r); r += 8; }
            if (lho === 0xffffffff) { lho = u64le(cd, r); r += 8; }
            break;
          }
          q += 4 + sz;
        }
      }

      const entry = { name, method, csize, usize, lho, flags };
      entries.push(entry);
      if (!map.has(name)) map.set(name, entry);
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (!entries.length) throw new Error('IPA 压缩包里没有任何文件');
    return { entries, map };
  }

  function concatChunks(chunks, maxBytes) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const n = Math.max(0, Math.min(total, maxBytes));
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) {
      if (o >= n) break;
      const take = Math.min(c.length, n - o);
      out.set(c.subarray(0, take), o);
      o += take;
    }
    return out;
  }

  async function extractEntry(file, entry, maxBytes) {
    if (maxBytes === undefined) maxBytes = Infinity;
    const lh = new Uint8Array(await file.slice(entry.lho, entry.lho + 30).arrayBuffer());
    if (lh.length < 30 || u32(lh, 0) !== 0x04034b50) throw new Error('ZIP 数据头损坏');
    const nameLen = u16(lh, 26);
    const extraLen = u16(lh, 28);
    const start = entry.lho + 30 + nameLen + extraLen;
    const end = start + entry.csize;
    if (end > file.size) throw new Error('ZIP 数据超出文件范围');
    if (entry.csize === 0) return new Uint8Array(0);

    if (entry.method === 0) {
      const n = Math.min(entry.csize, maxBytes);
      return new Uint8Array(await file.slice(start, start + n).arrayBuffer());
    }
    if (entry.method !== 8) throw new Error('不支持的 ZIP 压缩方式（' + entry.method + '）');
    if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持解压，请使用新版 Chrome / Edge / Safari / Firefox');

    let ds;
    try { ds = new DecompressionStream('deflate-raw'); }
    catch (e) { throw new Error('浏览器不支持 deflate 解压，请升级浏览器'); }

    const reader = file.slice(start, end).stream().pipeThrough(ds).getReader();
    const chunks = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const r = await reader.read();
        if (r.done) break;
        chunks.push(r.value);
        total += r.value.length;
      }
    } finally {
      try { await reader.cancel(); } catch (e) { /* ignore */ }
    }
    return concatChunks(chunks, maxBytes);
  }

  /* ---------- plist ---------- */
  function parsePlist(bytes) {
    if (!bytes || !bytes.length) throw new Error('Info.plist 为空');
    if (bytes.length >= 8 && bytes[0] === 0x62 && bytes[1] === 0x70 && bytes[2] === 0x6c && bytes[3] === 0x69) {
      return parseBplist(bytes);
    }
    let text;
    try { text = te.decode(bytes); } catch (e) { throw new Error('无法解码 Info.plist'); }
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const idx = text.indexOf('<');
    if (idx < 0) throw new Error('无法识别的 Info.plist 格式');
    return parseXmlPlist(text.slice(idx));
  }

  function parseBplist(bytes) {
    const n = bytes.length;
    if (n < 40) throw new Error('bplist 数据过短');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tr = n - 32;
    const offSize = bytes[tr + 6];
    const refSize = bytes[tr + 7];
    const numObjects = readUIntBE(dv, tr + 8, 8);
    const topObject = readUIntBE(dv, tr + 16, 8);
    const offsetTable = readUIntBE(dv, tr + 24, 8);
    if (offSize < 1 || offSize > 8 || refSize < 1 || refSize > 8 || numObjects < 1 ||
        offsetTable + numObjects * offSize > tr) {
      throw new Error('bplist 结构异常');
    }

    const cache = new Map();

    function lengthAt(off, lo) {
      if (lo !== 0x0f) return [lo, off + 1];
      const m = bytes[off + 1];
      if ((m >> 4) !== 0x01) throw new Error('bplist 长度字段异常');
      const intLen = 1 << (m & 0x0f);
      return [readUIntBE(dv, off + 2, intLen), off + 2 + intLen];
    }

    function parseAt(off, dep) {
      if (dep > 24) throw new Error('bplist 嵌套过深');
      if (off < 8 || off >= tr) throw new Error('bplist 偏移越界');
      const marker = bytes[off];
      const hi = marker >> 4;
      const lo = marker & 0x0f;
      switch (hi) {
        case 0x0:
          if (marker === 0x08) return false;
          if (marker === 0x09) return true;
          return null;
        case 0x1: return readUIntBE(dv, off + 1, 1 << lo);
        case 0x2:
          if (lo === 2) return dv.getFloat32(off + 1, false);
          if (lo === 3) return dv.getFloat64(off + 1, false);
          return null;
        case 0x3: return new Date((dv.getFloat64(off + 1, false) + 978307200) * 1000);
        case 0x4: {
          const r = lengthAt(off, lo);
          return bytes.subarray(r[1], r[1] + r[0]);
        }
        case 0x5: {
          const r = lengthAt(off, lo);
          return te.decode(bytes.subarray(r[1], r[1] + r[0]));
        }
        case 0x6: {
          const r = lengthAt(off, lo);
          return te16.decode(bytes.subarray(r[1], r[1] + r[0] * 2));
        }
        case 0x8: return readUIntBE(dv, off + 1, lo + 1);
        case 0xa:
        case 0xc: {
          const r = lengthAt(off, lo);
          const arr = [];
          for (let i = 0; i < r[0]; i++) {
            const ref = readUIntBE(dv, r[1] + i * refSize, refSize);
            arr.push(objAt(ref, dep + 1));
          }
          return arr;
        }
        case 0xd: {
          const r = lengthAt(off, lo);
          const dict = {};
          for (let i = 0; i < r[0]; i++) {
            const kref = readUIntBE(dv, r[1] + i * refSize, refSize);
            const vref = readUIntBE(dv, r[1] + (r[0] + i) * refSize, refSize);
            const k = objAt(kref, dep + 1);
            dict[typeof k === 'string' ? k : String(k)] = objAt(vref, dep + 1);
          }
          return dict;
        }
        default:
          throw new Error('bplist 未知对象类型 0x' + marker.toString(16));
      }
    }

    function objAt(index, dep) {
      if (index < 0 || index >= numObjects) return null;
      if (cache.has(index)) return cache.get(index);
      const off = readUIntBE(dv, offsetTable + index * offSize, offSize);
      const v = parseAt(off, dep);
      cache.set(index, v);
      return v;
    }

    return objAt(topObject, 0);
  }

  function xmlToValue(node) {
    switch (node.nodeName) {
      case 'dict': {
        const obj = {};
        const kids = node.children;
        for (let i = 0; i + 1 < kids.length; i += 2) {
          if (kids[i].nodeName === 'key') obj[kids[i].textContent] = xmlToValue(kids[i + 1]);
        }
        return obj;
      }
      case 'array': {
        const arr = [];
        for (let i = 0; i < node.children.length; i++) arr.push(xmlToValue(node.children[i]));
        return arr;
      }
      case 'string': return node.textContent || '';
      case 'integer': return parseInt(node.textContent, 10);
      case 'real': return parseFloat(node.textContent);
      case 'true': return true;
      case 'false': return false;
      case 'date': return new Date(node.textContent);
      case 'data': return node.textContent || '';
      default: return null;
    }
  }

  function parseXmlPlist(text) {
    if (typeof DOMParser === 'undefined') throw new Error('当前环境不支持 XML 解析');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc || !doc.documentElement) throw new Error('XML plist 解析失败');
    const root = doc.documentElement;
    if (root.nodeName === 'parsererror' || doc.getElementsByTagName('parsererror').length) throw new Error('XML plist 解析失败');
    if (!root.firstElementChild) return {};
    return xmlToValue(root.firstElementChild);
  }

  /* ---------- Mach-O ---------- */
  const ARCH_NAMES = {
    '12:6': 'armv6', '12:9': 'armv7', '12:10': 'armv7f', '12:11': 'armv7s', '12:12': 'armv7k',
    '12:14': 'armv8', '12:13': 'armv7em',
    '16777228:0': 'arm64', '16777228:1': 'arm64v8', '16777228:2': 'arm64e',
    '33554444:0': 'arm64_32', '7:3': 'i386', '16777223:3': 'x86_64', '16777223:8': 'x86_64h'
  };
  function archName(cputype, subtype) {
    const k = cputype + ':' + subtype;
    if (ARCH_NAMES[k]) return ARCH_NAMES[k];
    if (cputype === 12) return 'arm';
    if (cputype === 16777228) return 'arm64';
    if (cputype === 7) return 'i386';
    if (cputype === 16777223) return 'x86_64';
    return 'cpu' + cputype.toString(16);
  }

  function decodeVer(v) {
    if (!v) return null;
    const major = (v >>> 16) & 0xffff;
    const minor = (v >>> 8) & 0xff;
    const patch = v & 0xff;
    return patch ? major + '.' + minor + '.' + patch : major + '.' + minor;
  }

  function parseThinMachO(dv, base, len) {
    if (base + 28 > dv.byteLength) return null;
    const magic = dv.getUint32(base, false);
    let is64, le;
    if (magic === 0xfeedfacf) { is64 = true; le = false; }
    else if (magic === 0xcffaedfe) { is64 = true; le = true; }
    else if (magic === 0xfeedface) { is64 = false; le = false; }
    else if (magic === 0xcefaedfe) { is64 = false; le = true; }
    else return null;

    const limit = Math.min(dv.byteLength, base + len);
    const cputype = dv.getUint32(base + 4, le);
    const cpusubtype = dv.getUint32(base + 8, le) & 0x00ffffff;
    const ncmds = dv.getUint32(base + 16, le);
    let p = base + (is64 ? 32 : 28);
    let minOS = null, sdk = null, platform = null, minName = null;

    for (let i = 0; i < ncmds && i < 4096; i++) {
      if (p + 8 > limit) break;
      const cmd = dv.getUint32(p, le);
      const cmdsize = dv.getUint32(p + 4, le);
      if (cmdsize < 8) break;
      if (cmd === 0x32 && p + 20 <= limit) {
        platform = dv.getUint32(p + 8, le);
        const mo = decodeVer(dv.getUint32(p + 12, le));
        if (mo) minOS = mo;
        sdk = decodeVer(dv.getUint32(p + 16, le));
      } else if ((cmd === 0x24 || cmd === 0x25 || cmd === 0x2f || cmd === 0x30) && p + 16 <= limit) {
        minName = cmd === 0x24 ? 'macos' : cmd === 0x25 ? 'ios' : cmd === 0x2f ? 'tvos' : 'watchos';
        if (!minOS) minOS = decodeVer(dv.getUint32(p + 8, le));
        if (!sdk) sdk = decodeVer(dv.getUint32(p + 12, le));
      }
      p += cmdsize;
    }
    return { cputype, cpusubtype, minOS, sdk, platform, minName };
  }

  function parseMachO(bytes) {
    const out = [];
    if (!bytes || bytes.length < 28) return out;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, false);

    if (magic === 0xcafebabe || magic === 0xcafebabf) {
      const is64 = magic === 0xcafebabf;
      const n = Math.min(dv.getUint32(4, false), 64);
      const es = is64 ? 32 : 20;
      let p = 8;
      for (let i = 0; i < n && p + es <= bytes.length; i++) {
        const cputype = dv.getUint32(p, false);
        const cpusubtype = dv.getUint32(p + 4, false) & 0x00ffffff;
        const off = is64 ? Number(dv.getBigUint64(p + 8, false)) : dv.getUint32(p + 8, false);
        const size = is64 ? Number(dv.getBigUint64(p + 16, false)) : dv.getUint32(p + 12, false);
        const s = parseThinMachO(dv, off, size);
        if (s) {
          if (!s.cputype) { s.cputype = cputype; s.cpusubtype = cpusubtype; }
          out.push(s);
        } else if (off < dv.byteLength) {
          out.push({ cputype, cpusubtype, minOS: null, sdk: null, platform: null, minName: null });
        }
        p += es;
      }
      return out;
    }

    const s = parseThinMachO(dv, 0, bytes.length);
    if (s) out.push(s);
    return out;
  }

  function fatSliceOffsets(bytes) {
    if (!bytes || bytes.length < 8) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = dv.getUint32(0, false);
    if (magic !== 0xcafebabe && magic !== 0xcafebabf) return null;
    const is64 = magic === 0xcafebabf;
    const n = Math.min(dv.getUint32(4, false), 64);
    const es = is64 ? 32 : 20;
    const offsets = [];
    let p = 8;
    for (let i = 0; i < n; i++) {
      if (p + es > bytes.length) return { is64, offsets, incomplete: true };
      offsets.push(is64 ? Number(dv.getBigUint64(p + 8, false)) : dv.getUint32(p + 8, false));
      p += es;
    }
    return { is64, offsets, incomplete: false };
  }

  /* 只保留指定偏移窗口内的解压数据（避免为读 slice 头而缓存整个大二进制） */
  async function readSparseWindows(file, entry, offsets, windowSize) {
    if (entry.method !== 8) return null;
    const lh = new Uint8Array(await file.slice(entry.lho, entry.lho + 30).arrayBuffer());
    if (lh.length < 30 || u32(lh, 0) !== 0x04034b50) return null;
    const start = entry.lho + 30 + u16(lh, 26) + u16(lh, 28);
    const end = start + entry.csize;
    if (entry.csize === 0) return null;

    const wins = offsets.map(function (off, idx) {
      return { off: off, end: off + windowSize, parts: [], got: 0, idx: idx };
    }).sort(function (a, b) { return a.off - b.off; });

    let reader;
    try { reader = file.slice(start, end).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(); }
    catch (e) { return null; }

    let pos = 0, wi = 0;
    try {
      while (wi < wins.length) {
        const r = await reader.read();
        if (r.done) break;
        const chunk = r.value;
        const cStart = pos, cEnd = pos + chunk.length;
        while (wi < wins.length && wins[wi].end <= cStart) wi++;
        for (let k = wi; k < wins.length; k++) {
          const w = wins[k];
          if (w.off >= cEnd) break;
          const a = Math.max(w.off, cStart), b = Math.min(w.end, cEnd);
          if (b > a) {
            w.parts.push(chunk.subarray(a - cStart, b - cStart));
            w.got += b - a;
          }
        }
        while (wi < wins.length && wins[wi].got >= (wins[wi].end - wins[wi].off)) wi++;
        pos = cEnd;
      }
    } finally {
      try { await reader.cancel(); } catch (e) { /* ignore */ }
    }

    const out = new Array(offsets.length).fill(null);
    for (const w of wins) {
      if (!w.got) continue;
      const n = Math.min(w.got, windowSize);
      const buf = new Uint8Array(n);
      let o = 0;
      for (const p of w.parts) {
        const take = Math.min(p.length, n - o);
        if (take <= 0) break;
        buf.set(p.subarray(0, take), o);
        o += take;
      }
      out[w.idx] = buf;
    }
    return out;
  }

  async function readExecutableSlices(file, entry) {
    const headLimit = 1024 * 1024;
    const head = await extractEntry(file, entry, headLimit);
    const slices = parseMachO(head);
    const fat = fatSliceOffsets(head);
    if (!fat || !fat.offsets.length) return slices;

    // 所有 slice 的 Mach-O 头都已在首批数据内，无需继续读取
    const complete = !fat.incomplete && slices.length === fat.offsets.length &&
      slices.every(function (s) { return s.minOS || s.platform != null || s.minName; });
    if (complete) return slices;

    try {
      const wins = await readSparseWindows(file, entry, fat.offsets, 768 * 1024);
      if (wins) {
        const rebuilt = [];
        for (let i = 0; i < wins.length; i++) {
          const w = wins[i];
          if (!w || w.length < 28) continue;
          const dv = new DataView(w.buffer, w.byteOffset, w.byteLength);
          const s = parseThinMachO(dv, 0, w.length);
          if (s) rebuilt.push(s);
        }
        if (rebuilt.length) return rebuilt;
      }
    } catch (e) { /* 保留已解析的部分 */ }
    return slices;
  }

  /* ---------- 单文件分析 ---------- */
  const DEVICE_NAMES = { 1: 'iPhone', 2: 'iPad', 3: 'Apple TV', 4: 'Apple Watch', 5: 'HomePod', 7: 'Mac' };

  async function analyzeIpa(file) {
    const zip = await openZip(file);

    const infoEntries = zip.entries.filter(function (e) {
      if (!/(^|\/)[^/]+\.app\/Info\.plist$/i.test(e.name)) return false;
      if (/\/(Watch|PlugIns|Frameworks|Extensions|AppClips|WatchKit)\//i.test(e.name)) return false;
      return true;
    }).sort(function (a, b) { return a.name.length - b.name.length; });

    if (!infoEntries.length) throw new Error('没有找到 .app/Info.plist，可能不是 IPA 文件');
    const infoEntry = infoEntries[0];
    const appDir = infoEntry.name.slice(0, infoEntry.name.length - 'Info.plist'.length);

    const rawInfo = await extractEntry(file, infoEntry, 16 * 1024 * 1024);
    const info = parsePlist(rawInfo);
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('Info.plist 内容不是字典结构');

    const s = function (v) { return v == null ? '' : typeof v === 'string' ? v : String(v); };

    const name = s(info.CFBundleDisplayName).trim() || s(info.CFBundleName).trim() || file.name.replace(/\.(ipa|zip)$/i, '');
    const bundleId = s(info.CFBundleIdentifier).trim();
    const shortVersion = s(info.CFBundleShortVersionString).trim();
    const buildVersion = s(info.CFBundleVersion).trim();

    const families = Array.isArray(info.UIDeviceFamily) ? info.UIDeviceFamily : [];
    const devices = [];
    for (const f of families) {
      const d = DEVICE_NAMES[Number(f)] || ('设备 ' + f);
      if (d && devices.indexOf(d) < 0) devices.push(d);
    }
    if (/macos/i.test(s(info.DTPlatformName)) && devices.indexOf('Mac') < 0) devices.push('Mac');

    // 找主可执行文件
    let exeEntry = null;
    const exeName = s(info.CFBundleExecutable).trim();
    if (exeName) {
      exeEntry = zip.map.get(appDir + exeName) ||
        zip.entries.find(function (e) { return e.name.toLowerCase() === (appDir + exeName).toLowerCase(); }) || null;
    }
    if (!exeEntry) {
      exeEntry = zip.entries.find(function (e) {
        return e.name.indexOf(appDir) === 0 && e.name.indexOf('/', appDir.length) === -1 && !/\.[A-Za-z0-9]+$/.test(e.name.slice(appDir.length));
      }) || null;
    }

    let slices = [];
    if (exeEntry) {
      try { slices = await readExecutableSlices(file, exeEntry); } catch (e) { slices = []; }
    }

    const archs = [];
    for (const sl of slices) {
      const a = archName(sl.cputype, sl.cpusubtype);
      if (a && archs.indexOf(a) < 0) archs.push(a);
    }

    // 最低系统：Info.plist 优先，其次 Mach-O 里的 iOS minos
    let minOS = s(info.MinimumOSVersion).trim();
    let minOSVer = parseVer(minOS);
    let minSource = minOSVer ? 'plist' : null;

    let binMin = null, binSdk = null;
    for (const sl of slices) {
      if (sl.minOS && (sl.platform === 2 || sl.minName === 'ios')) { binMin = sl.minOS; binSdk = sl.sdk || binSdk; break; }
    }
    if (!minOSVer && binMin) {
      minOS = binMin;
      minOSVer = parseVer(binMin);
      minSource = 'binary';
    }

    const sdk = s(info.DTSDKName).trim() || s(info.DTPlatformName).trim() || binSdk || '';

    // 图标
    let iconUrl = null;
    const iconCands = zip.entries.filter(function (e) {
      return e.name.indexOf(appDir) === 0 && e.name.indexOf('/', appDir.length) === -1 &&
        /\.png$/i.test(e.name) && /icon/i.test(e.name) && e.usize > 0 && e.usize <= 4 * 1024 * 1024;
    }).sort(function (a, b) { return b.usize - a.usize; });
    if (iconCands.length) {
      try {
        const b = await extractEntry(file, iconCands[0], 4 * 1024 * 1024);
        if (b.length > 8 && typeof URL !== 'undefined' && URL.createObjectURL) {
          iconUrl = URL.createObjectURL(new Blob([b], { type: 'image/png' }));
        }
      } catch (e) { /* 图标失败不影响结果 */ }
    }

    return {
      fileName: file.name,
      fileSize: file.size,
      name: name,
      bundleId: bundleId,
      shortVersion: shortVersion || buildVersion || '—',
      buildVersion: buildVersion,
      minOS: minOS || null,
      minOSVer: minOSVer,
      minSource: minSource,
      binMin: binMin,
      binSdk: binSdk,
      archs: archs,
      devices: devices,
      sdk: sdk,
      iconUrl: iconUrl,
      error: null
    };
  }

  globalThis.IPACore = {
    parseVer: parseVer,
    cmpVer: cmpVer,
    formatVer: formatVer,
    osHue: osHue,
    formatSize: formatSize,
    openZip: openZip,
    extractEntry: extractEntry,
    parsePlist: parsePlist,
    parseBplist: parseBplist,
    parseMachO: parseMachO,
    analyzeIpa: analyzeIpa
  };
})();

(function () {
  'use strict';
  const C = globalThis.IPACore;
  const $ = function (s) { return document.querySelector(s); };
  const esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  const el = {
    hero: $('#hero'), results: $('#results'),
    dropzone: $('#dropzone'), dzTitle: $('#dzTitle'), dzSub: $('#dzSub'),
    pickFiles: $('#pickFiles'), pickFolder: $('#pickFolder'),
    filePicker: $('#filePicker'), folderPicker: $('#folderPicker'),
    progress: $('#progress'), pCount: $('#pCount'), pFill: $('#pFill'), pFile: $('#pFile'),
    summary: $('#summary'), stTotal: $('#stTotal'), stOk: $('#stOk'), stOkLabel: $('#stOkLabel'),
    stBad: $('#stBad'), stAvg: $('#stAvg'), distNote: $('#distNote'), distBar: $('#distBar'),
    toolbar: $('#toolbar'), searchInput: $('#searchInput'), targetOS: $('#targetOS'), osList: $('#osList'),
    btnCsv: $('#btnCsv'), btnJson: $('#btnJson'), btnClear: $('#btnClear'),
    renamePanel: $('#renamePanel'), rnPreview: $('#rnPreview'),
    rpDefault: $('#rpDefault'), rpFull: $('#rpFull'),
    btnRenameZip: $('#btnRenameZip'), btnCopyNames: $('#btnCopyNames'),
    rnOptions: Array.from(document.querySelectorAll('.rp-opt input[data-rn]')),
    tableCard: $('#tableCard'), tbody: $('#tbody'), emptyFilter: $('#emptyFilter'), toast: $('#toast')
  };

  let records = [];
  let nextId = 1;
  let sortKey = 'minOS';
  let sortDir = -1;
  let searchQuery = '';
  const queue = [];
  let draining = false;
  let sessionTotal = 0;
  let sessionDone = 0;

  /* ---------- 系统版本候选 ---------- */
  (function () {
    const opts = [];
    for (let i = 12; i <= 26; i++) opts.push(i + '.0');
    ['15.8', '16.7', '17.6', '18.5', '26.1'].forEach(function (v) { opts.push(v); });
    el.osList.innerHTML = opts.map(function (v) { return '<option value="' + v + '"></option>'; }).join('');
  })();

  /* ---------- 小工具 ---------- */
  let toastTimer = 0;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2400);
  }
  function firstChar(s) {
    const a = Array.from(String(s || '?').trim());
    return (a[0] || '?').toUpperCase();
  }
  function currentTarget() {
    return C.parseVer(el.targetOS.value) || [16, 0, 0];
  }
  function stamp() {
    const d = new Date();
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  /* ---------- 重命名导出 ---------- */
  function renameOpts() {
    const o = { name: false, version: false, bundle: false, minOS: false };
    for (const inp of el.rnOptions) o[inp.getAttribute('data-rn')] = inp.checked;
    return o;
  }
  function safeName(s) {
    return String(s == null ? '' : s)
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, '');
  }
  function buildNewName(r, opts) {
    const parts = [];
    const fallback = safeName((r.fileName || '').replace(/\.(ipa|zip)$/i, ''));
    if (opts.name) parts.push(safeName(r.name) || fallback);
    if (opts.version) parts.push(safeName(r.shortVersion));
    if (opts.bundle) parts.push(safeName(r.bundleId));
    let base = parts.filter(Boolean).join('_');
    if (opts.minOS) {
      const ver = C.formatVer(r.minOSVer) || safeName(r.minOS || '');
      if (ver) base += '(os' + ver + ')';
    }
    return (base || fallback || 'App') + '.ipa';
  }
  function updatePreview() {
    const opts = renameOpts();
    const sample = records.find(function (r) { return !r.error; }) || {
      name: 'Demo', shortVersion: '1.0.0', bundleId: 'com.demo',
      minOS: '6.0', minOSVer: [6, 0, 0], fileName: 'Demo.ipa'
    };
    el.rnPreview.textContent = buildNewName(sample, opts);
    for (const inp of el.rnOptions) {
      const lab = inp.closest('.rp-opt');
      if (lab) lab.classList.toggle('on', inp.checked);
    }
    const all = Object.keys(opts).every(function (k) { return opts[k]; });
    el.rpFull.classList.toggle('active', all);
    el.rpDefault.classList.toggle('active', !all && opts.name && opts.version && opts.minOS && !opts.bundle);
  }
  function uniqueNames(list) {
    const used = new Set();
    return list.map(function (item) {
      let name = item.name;
      if (!used.has(name)) { used.add(name); return Object.assign({}, item, { name: name }); }
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      let i = 2, cand;
      do { cand = stem + '-' + i + ext; i++; } while (used.has(cand));
      used.add(cand);
      return Object.assign({}, item, { name: cand });
    });
  }
  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();
  async function crc32OfFile(file) {
    let crc = 0xffffffff;
    const step = 1024 * 1024;
    for (let off = 0; off < file.size; off += step) {
      const buf = new Uint8Array(await file.slice(off, off + step).arrayBuffer());
      for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  /* 以 ZIP store 模式打包，分块计算 CRC，不把整包读进内存 */
  async function buildZip(entries, onStep) {
    const chunks = [];
    const dir = [];
    const enc = new TextEncoder();
    let offset = 0;
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      const nameBytes = enc.encode(e.name);
      const crc = await crc32OfFile(e.file);
      const local = new Uint8Array(30 + nameBytes.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, 0x21, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, e.file.size, true);
      dv.setUint32(22, e.file.size, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local, e.file);

      const cd = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x21, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, e.file.size, true);
      cv.setUint32(24, e.file.size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      dir.push(cd);
      offset += local.length + e.file.size;
      if (onStep) onStep(idx + 1, entries.length);
    }
    const cdOffset = offset;
    let cdSize = 0;
    for (const d of dir) { chunks.push(d); cdSize += d.length; }
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, cdOffset, true);
    ev.setUint16(20, 0, true);
    chunks.push(eocd);
    return new Blob(chunks, { type: 'application/zip' });
  }
  function downloadOne(id) {
    const r = records.find(function (x) { return x.id === id; });
    if (!r || r.error || !r.file) { toast('该文件无法重命名'); return; }
    const name = buildNewName(r, renameOpts());
    downloadBlob(name, r.file);
    toast('已下载：' + name);
  }
  async function downloadAllRenamed() {
    const opts = renameOpts();
    const valid = records.filter(function (r) { return !r.error && r.file; });
    if (!valid.length) { toast('没有可重命名的应用'); return; }
    const entries = uniqueNames(valid.map(function (r) {
      return { name: buildNewName(r, opts), file: r.file };
    }));
    el.btnRenameZip.disabled = true;
    const oldText = el.btnRenameZip.textContent;
    try {
      const blob = await buildZip(entries, function (i, total) {
        el.btnRenameZip.textContent = '正在打包 ' + i + ' / ' + total;
      });
      downloadBlob('IPA重命名_' + stamp() + '.zip', blob);
      toast('已打包 ' + entries.length + ' 个重命名 IPA');
    } catch (err) {
      toast('打包失败：' + ((err && err.message) || String(err)));
    } finally {
      el.btnRenameZip.disabled = false;
      el.btnRenameZip.textContent = oldText;
    }
  }
  async function copyNames() {
    const opts = renameOpts();
    const names = uniqueNames(records.filter(function (r) { return !r.error; }).map(function (r) {
      return { name: buildNewName(r, opts) };
    })).map(function (x) { return x.name; });
    if (!names.length) { toast('没有可复制的文件名'); return; }
    const text = names.join('\n');
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('fallback');
      await navigator.clipboard.writeText(text);
      toast('已复制 ' + names.length + ' 个文件名');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? '已复制 ' + names.length + ' 个文件名' : '复制失败，请手动选择');
    }
  }

  /* ---------- 文件收集 ---------- */
  async function walkEntry(entry, out, state, depth) {
    if (depth > 8) return;
    if (entry.isFile) {
      const f = await new Promise(function (res) { entry.file(res, function () { res(null); }); });
      if (f) out.push(f);
    } else if (entry.isDirectory) {
      if (/\.app$/i.test(entry.name)) state.hasAppDir = true;
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise(function (res) { reader.readEntries(res, function () { res([]); }); });
        if (!batch || !batch.length) break;
        for (const c of batch) await walkEntry(c, out, state, depth + 1);
      }
    }
  }

  function collectFromDataTransfer(dt) {
    const files = [];
    const state = { hasAppDir: false };
    const entries = [];
    if (dt.items && dt.items.length) {
      for (let i = 0; i < dt.items.length; i++) {
        const it = dt.items[i];
        if (it.kind !== 'file') continue;
        const en = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null;
        if (en) entries.push(en);
        else { const f = it.getAsFile(); if (f) files.push(f); }
      }
    } else if (dt.files) {
      for (let i = 0; i < dt.files.length; i++) files.push(dt.files[i]);
    }
    if (!entries.length) return Promise.resolve({ files: files, state: state });
    return (async function () {
      for (const en of entries) {
        try { await walkEntry(en, files, state, 0); } catch (e) { /* ignore */ }
      }
      return { files: files, state: state };
    })();
  }

  /* ---------- 队列 ---------- */
  function enqueueFiles(files, meta) {
    meta = meta || {};
    const existing = new Set(records.map(function (r) { return r.fileName + '|' + r.fileSize; }));
    const queued = new Set(queue.map(function (f) { return f.name + '|' + f.size; }));
    let skipped = 0, added = 0;
    for (const f of files) {
      if (!/\.(ipa|zip)$/i.test(f.name)) { skipped++; continue; }
      const k = f.name + '|' + f.size;
      if (existing.has(k) || queued.has(k)) { skipped++; continue; }
      queue.push(f);
      queued.add(k);
      added++;
    }
    if (!added) {
      if (meta.hasAppDir) toast('检测到 .app 目录：请把它压缩成 .ipa 再拖入');
      else if (files.length) toast('没有找到新的 .ipa 文件（已跳过 ' + skipped + ' 个）');
      else toast('没有找到 .ipa 文件');
      return;
    }
    if (skipped && added) toast('已跳过 ' + skipped + ' 个重复或非 IPA 文件');
    if (!draining) drain();
  }

  function setProgress(done, total, fileName) {
    el.pCount.textContent = done + ' / ' + total;
    el.pFill.style.width = (total ? Math.min(100, (done / total) * 100) : 0) + '%';
    if (fileName !== undefined) el.pFile.textContent = fileName;
  }

  async function drain() {
    draining = true;
    sessionDone = 0;
    sessionTotal = queue.length;
    el.progress.hidden = false;
    setProgress(0, sessionTotal, queue[0] ? queue[0].name : '');

    while (queue.length) {
      const f = queue[0];
      setProgress(sessionDone, sessionTotal, f.name);
      await new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); });

      let rec;
      try {
        rec = await C.analyzeIpa(f);
        rec.id = nextId++;
        rec.file = f;
      } catch (err) {
        rec = {
          id: nextId++, fileName: f.name, fileSize: f.size,
          name: f.name.replace(/\.(ipa|zip)$/i, ''), bundleId: '', shortVersion: '', buildVersion: '',
          minOS: null, minOSVer: null, minSource: null, binMin: null, binSdk: null,
          archs: [], devices: [], sdk: '', iconUrl: null,
          error: (err && err.message) || String(err)
        };
      }
      queue.shift();
      records.push(rec);
      sessionDone++;
      setProgress(sessionDone, sessionTotal, f.name);
      scheduleRender();
    }

    setProgress(sessionTotal, sessionTotal, '');
    setTimeout(function () { if (!draining) el.progress.hidden = true; }, 420);
    draining = false;
    if (queue.length) drain();
  }

  /* ---------- 渲染 ---------- */
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(function () { renderQueued = false; render(); });
  }

  function compareRecords(a, b) {
    if (a.error && !b.error) return 1;
    if (!a.error && b.error) return -1;
    const dir = sortDir;
    if (sortKey === 'minOS') {
      const va = a.minOSVer, vb = b.minOSVer;
      if (!va && !vb) return 0;
      if (!va) return 1;
      if (!vb) return -1;
      const c = C.cmpVer(va, vb);
      return c !== 0 ? c * dir : 0;
    }
    if (sortKey === 'name') {
      const c = (a.name || '').localeCompare(b.name || '', 'zh');
      return c !== 0 ? c * dir : 0;
    }
    if (sortKey === 'version') {
      const va = C.parseVer(a.shortVersion), vb = C.parseVer(b.shortVersion);
      if (!va && !vb) return 0;
      if (!va) return 1;
      if (!vb) return -1;
      const c = C.cmpVer(va, vb);
      return c !== 0 ? c * dir : 0;
    }
    if (sortKey === 'size') {
      return (a.fileSize - b.fileSize) * dir;
    }
    if (sortKey === 'status') {
      const target = currentTarget();
      const rank = function (r) {
        if (r.error || !r.minOSVer) return 2;
        return C.cmpVer(target, r.minOSVer) >= 0 ? 0 : 1;
      };
      return (rank(a) - rank(b)) * dir;
    }
    return 0;
  }

  function rowHtml(r, target) {
    const delBtn = '<button class="del" data-id="' + r.id + '" title="移除" aria-label="移除">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button>';
    const dlBtn = '<button class="dl" data-id="' + r.id + '" title="下载重命名：' + esc(buildNewName(r, renameOpts())) + '" aria-label="下载重命名">' +
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg></button>';
    const delErr = '<td class="ops"><div class="ops-inner">' + delBtn + '</div></td>';
    const del = '<td class="ops"><div class="ops-inner">' + dlBtn + delBtn + '</div></td>';

    if (r.error) {
      return '<tr class="err">' +
        '<td><div class="app-cell"><div class="appicon ph err-face">!</div><div class="app-meta">' +
        '<div class="app-name">' + esc(r.fileName) + '</div>' +
        '<div class="app-bid">解析失败 · ' + esc(r.error) + '</div></div></div></td>' +
        '<td class="muted">—</td><td class="muted">—</td><td class="muted">—</td><td class="muted">—</td>' +
        '<td><span class="state bad">无法读取</span></td>' +
        '<td class="c-size">' + C.formatSize(r.fileSize) + '</td>' + delErr + '</tr>';
    }

    const supported = r.minOSVer ? C.cmpVer(target, r.minOSVer) >= 0 : null;
    const h = r.minOSVer ? C.osHue(r.minOSVer) : 210;
    const badge = r.minOSVer
      ? '<span class="badge" style="--h:' + h.toFixed(0) + '" title="MinimumOSVersion' + (r.minSource === 'binary' ? '（来自可执行文件）' : '') + '">iOS ' + esc(C.formatVer(r.minOSVer)) + '</span>'
      : '<span class="badge unk">未知</span>';
    const state = supported === null
      ? '<span class="state unk">—</span>'
      : supported
        ? '<span class="state ok">可安装</span>'
        : '<span class="state bad">需 iOS ' + esc(C.formatVer(r.minOSVer)) + '+</span>';
    const archs = r.archs && r.archs.length
      ? r.archs.map(function (a) { return '<span class="chip">' + esc(a) + '</span>'; }).join('')
      : '<span class="muted">—</span>';
    const devs = r.devices && r.devices.length ? esc(r.devices.join(' · ')) : '<span class="muted">—</span>';
    const icon = r.iconUrl
      ? '<img class="appicon" src="' + r.iconUrl + '" alt="" loading="lazy">'
      : '<div class="appicon ph" style="--h:' + h.toFixed(0) + '">' + esc(firstChar(r.name)) + '</div>';
    const tip = ['文件：' + r.fileName, '构建 SDK：' + (r.sdk || '未知'), r.binMin ? '二进制 minos：' + r.binMin : '']
      .filter(Boolean).join('\n');

    return '<tr' + (supported === false ? ' class="unsupported"' : '') + ' title="' + esc(tip) + '">' +
      '<td><div class="app-cell">' + icon + '<div class="app-meta">' +
      '<div class="app-name">' + esc(r.name) + '</div>' +
      '<div class="app-bid">' + esc(r.bundleId || '—') + '</div></div></div></td>' +
      '<td><div class="v-main">' + esc(r.shortVersion) + '</div>' +
      (r.buildVersion && r.buildVersion !== r.shortVersion ? '<div class="v-build">' + esc(r.buildVersion) + '</div>' : '') + '</td>' +
      '<td>' + badge + '</td>' +
      '<td>' + archs + '</td>' +
      '<td style="white-space:nowrap;color:#b5c1d6">' + devs + '</td>' +
      '<td>' + state + '</td>' +
      '<td class="c-size">' + C.formatSize(r.fileSize) + '</td>' +
      del + '</tr>';
  }

  function renderSummary(target) {
    const total = records.length;
    let ok = 0, bad = 0, unknown = 0, failed = 0;
    let sum = 0, cnt = 0;
    const dist = new Map();
    for (const r of records) {
      if (r.error) { failed++; continue; }
      if (!r.minOSVer) { unknown++; continue; }
      if (C.cmpVer(target, r.minOSVer) >= 0) ok++; else bad++;
      sum += r.minOSVer[0] + r.minOSVer[1] / 10;
      cnt++;
      const m = r.minOSVer[0];
      dist.set(m, (dist.get(m) || 0) + 1);
    }

    el.stTotal.textContent = String(total);
    el.stOk.textContent = String(ok);
    el.stOkLabel.textContent = 'iOS ' + C.formatVer(target) + ' 可安装';
    el.stBad.textContent = String(bad);
    el.stAvg.textContent = cnt ? (sum / cnt).toFixed(1) : '—';

    const note = [];
    if (unknown) note.push(unknown + ' 个未标明最低系统');
    if (failed) note.push(failed + ' 个解析失败');
    el.distNote.textContent = note.join(' · ');

    const majors = Array.from(dist.keys()).sort(function (a, b) { return a - b; });
    if (!majors.length) { el.distBar.innerHTML = ''; return; }
    const max = Math.max.apply(null, majors.map(function (m) { return dist.get(m); }));
    el.distBar.innerHTML = majors.map(function (m) {
      const c = dist.get(m);
      const pct = Math.round((c / cnt) * 100);
      const h = C.osHue([m, 0, 0]).toFixed(0);
      const label = c / max >= 0.42 ? ('iOS ' + m + ' · ' + c) : String(c);
      return '<div class="seg" style="flex:' + c + ' 1 0;--h:' + h + ';min-width:' + (22 + c * 14) + 'px" title="iOS ' + m + ' · ' + c + ' 个应用（' + pct + '%）">' + label + '</div>';
    }).join('');
  }

  function render() {
    const hasAny = records.length > 0;
    el.dropzone.classList.toggle('compact', hasAny);
    el.hero.classList.toggle('compact', hasAny);
    el.results.hidden = !hasAny;
    el.dzTitle.textContent = hasAny ? '继续拖入更多 .ipa 文件' : '把 .ipa 文件拖到这里';
    el.summary.hidden = !hasAny;
    el.toolbar.hidden = !hasAny;
    el.renamePanel.hidden = !hasAny;
    el.tableCard.hidden = !hasAny;
    updatePreview();
    if (!hasAny) { el.tbody.innerHTML = ''; return; }

    const target = currentTarget();
    renderSummary(target);

    const q = searchQuery.trim().toLowerCase();
    let rows = records;
    if (q) {
      rows = records.filter(function (r) {
        return (r.name || '').toLowerCase().indexOf(q) >= 0 ||
          (r.bundleId || '').toLowerCase().indexOf(q) >= 0 ||
          (r.fileName || '').toLowerCase().indexOf(q) >= 0;
      });
    }
    rows = rows.slice().sort(compareRecords);

    el.tbody.innerHTML = rows.map(function (r) { return rowHtml(r, target); }).join('');
    el.emptyFilter.hidden = rows.length !== 0;

    const ths = document.querySelectorAll('thead th[data-key]');
    for (let i = 0; i < ths.length; i++) {
      const th = ths[i];
      const on = th.getAttribute('data-key') === sortKey;
      th.classList.toggle('sorted', on);
      const ar = th.querySelector('.ar');
      if (ar) ar.textContent = on ? (sortDir < 0 ? '↓' : '↑') : '';
    }
  }

  /* ---------- 导出 ---------- */
  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function exportCsv() {
    if (!records.length) return;
    const target = currentTarget();
    const tl = C.formatVer(target);
    const rows = [['文件名', '应用名称', 'Bundle ID', '版本', '构建号', '最低系统', '来源', '架构', '设备', '构建 SDK', '大小(MB)', '检测系统', '是否支持', '错误']];
    for (const r of records) {
      if (r.error) {
        rows.push([r.fileName, '', '', '', '', '', '', '', '', '', (r.fileSize / 1048576).toFixed(2), tl, '解析失败', r.error]);
        continue;
      }
      const sup = r.minOSVer ? (C.cmpVer(target, r.minOSVer) >= 0 ? '支持' : '不支持') : '未知';
      rows.push([
        r.fileName, r.name, r.bundleId, r.shortVersion, r.buildVersion,
        r.minOSVer ? C.formatVer(r.minOSVer) : '', r.minSource || '',
        (r.archs || []).join(' / '), (r.devices || []).join(' / '), r.sdk || '',
        (r.fileSize / 1048576).toFixed(2), tl, sup, ''
      ]);
    }
    const text = '\ufeff' + rows.map(function (row) { return row.map(csvCell).join(','); }).join('\r\n');
    download('IPA最低系统_' + stamp() + '.csv', text, 'text/csv;charset=utf-8');
    toast('已导出 CSV');
  }

  function exportJson() {
    if (!records.length) return;
    const target = currentTarget();
    const out = records.map(function (r) {
      return {
        fileName: r.fileName,
        fileSize: r.fileSize,
        name: r.name,
        bundleId: r.bundleId,
        version: r.shortVersion,
        build: r.buildVersion,
        minOS: r.minOSVer ? C.formatVer(r.minOSVer) : null,
        minOSSource: r.minSource,
        archs: r.archs || [],
        devices: r.devices || [],
        sdk: r.sdk || '',
        supportedOnTarget: r.minOSVer ? C.cmpVer(target, r.minOSVer) >= 0 : null,
        error: r.error || null
      };
    });
    download('IPA最低系统_' + stamp() + '.json', JSON.stringify({ targetOS: C.formatVer(target), apps: out }, null, 2), 'application/json');
    toast('已导出 JSON');
  }

  /* ---------- 事件 ---------- */
  el.dropzone.addEventListener('click', function (e) {
    if (e.target.closest('button')) return;
    el.filePicker.click();
  });
  el.dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.filePicker.click(); }
  });
  el.pickFiles.addEventListener('click', function (e) { e.stopPropagation(); el.filePicker.click(); });
  el.pickFolder.addEventListener('click', function (e) { e.stopPropagation(); el.folderPicker.click(); });

  el.filePicker.addEventListener('change', function () {
    const files = Array.from(el.filePicker.files || []);
    el.filePicker.value = '';
    if (files.length) enqueueFiles(files, {});
  });
  el.folderPicker.addEventListener('change', function () {
    const files = Array.from(el.folderPicker.files || []);
    el.folderPicker.value = '';
    if (files.length) enqueueFiles(files, {});
  });

  let dragDepth = 0;
  function setDrag(on) {
    el.dropzone.classList.toggle('drag', on);
    el.dzTitle.textContent = on ? '松开鼠标，开始解析' : (records.length ? '继续拖入更多 .ipa 文件' : '把 .ipa 文件拖到这里');
  }
  el.dropzone.addEventListener('dragenter', function (e) {
    e.preventDefault();
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    dragDepth++;
    setDrag(true);
  });
  el.dropzone.addEventListener('dragover', function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  el.dropzone.addEventListener('dragleave', function (e) {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setDrag(false);
  });
  el.dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    setDrag(false);
    if (!e.dataTransfer) return;
    collectFromDataTransfer(e.dataTransfer).then(function (res) {
      enqueueFiles(res.files, res.state);
    });
  });
  // 阻止浏览器在页面其它位置直接打开被拖入的文件
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });

  document.querySelector('thead').addEventListener('click', function (e) {
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    const k = th.getAttribute('data-key');
    if (sortKey === k) sortDir = -sortDir;
    else { sortKey = k; sortDir = (k === 'name' || k === 'version') ? 1 : -1; }
    render();
  });

  el.tbody.addEventListener('click', function (e) {
    const dl = e.target.closest('.dl');
    if (dl) { downloadOne(Number(dl.getAttribute('data-id'))); return; }
    const btn = e.target.closest('.del');
    if (!btn) return;
    const id = Number(btn.getAttribute('data-id'));
    const rec = records.find(function (r) { return r.id === id; });
    if (rec && rec.iconUrl) { try { URL.revokeObjectURL(rec.iconUrl); } catch (err) { /* ignore */ } }
    records = records.filter(function (r) { return r.id !== id; });
    render();
  });

  for (const inp of el.rnOptions) {
    inp.addEventListener('change', function () {
      updatePreview();
      scheduleRender();
    });
  }
  el.rpDefault.addEventListener('click', function () {
    const o = renameOpts();
    o.name = true; o.version = true; o.bundle = false; o.minOS = true;
    for (const inp of el.rnOptions) inp.checked = !!o[inp.getAttribute('data-rn')];
    updatePreview();
    scheduleRender();
  });
  el.rpFull.addEventListener('click', function () {
    for (const inp of el.rnOptions) inp.checked = true;
    updatePreview();
    scheduleRender();
  });
  el.btnRenameZip.addEventListener('click', downloadAllRenamed);
  el.btnCopyNames.addEventListener('click', copyNames);

  el.searchInput.addEventListener('input', function () {
    searchQuery = el.searchInput.value;
    scheduleRender();
  });
  el.targetOS.addEventListener('input', function () { scheduleRender(); });
  el.targetOS.addEventListener('change', function () { scheduleRender(); });

  el.btnCsv.addEventListener('click', exportCsv);
  el.btnJson.addEventListener('click', exportJson);
  el.btnClear.addEventListener('click', function () {
    for (const r of records) {
      if (r.iconUrl) { try { URL.revokeObjectURL(r.iconUrl); } catch (err) { /* ignore */ } }
    }
    records = [];
    el.searchInput.value = '';
    searchQuery = '';
    render();
    toast('已清空列表');
  });


  /* ---------- 页脚站点运行时间计时器（复制自 haonp.top） ---------- */
  (function () {
    const START_DATE = new Date(2026, 11, 26, 0, 0, 0);
    const fields = {
      days: document.getElementById('days'),
      hours: document.getElementById('hours'),
      minutes: document.getElementById('minutes'),
      seconds: document.getElementById('seconds')
    };
    if (Object.values(fields).some((el) => !el)) return;

    const pad = (value) => String(value).padStart(2, '0');

    function updateTimer() {
      const diff = Math.max(0, Date.now() - START_DATE.getTime());
      const oneDay = 24 * 60 * 60 * 1000;
      const oneHour = 60 * 60 * 1000;
      const oneMinute = 60 * 1000;

      fields.days.textContent = String(Math.floor(diff / oneDay));
      fields.hours.textContent = pad(Math.floor((diff % oneDay) / oneHour));
      fields.minutes.textContent = pad(Math.floor((diff % oneHour) / oneMinute));
      fields.seconds.textContent = pad(Math.floor((diff % oneMinute) / 1000));
    }

    updateTimer();
    window.setInterval(updateTimer, 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) updateTimer();
    });
  })();

  // 初始渲染
  render();
})();
