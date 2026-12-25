/* app.js —— 队员材料采集与 PDF 生成（纯前端，零依赖） */
(function () {
  'use strict';

  var A4 = { w: 1240, h: 1754 };
  var M = 96;                       // 页边距（像素）
  var MAX_SIDE = 1800;              // 单图最长边（压缩后）
  var DB_NAME = 'team-docs';
  var DB_STORE = 'draft';

  var SLOTS = [
    { key: 'idFront', name: '身份证 · 人像面', short: '身份证正面', hint: '四角拍全、文字清晰、避免反光', max: 1, capture: 'environment' },
    { key: 'idBack', name: '身份证 · 国徽面', short: '身份证反面', hint: '国徽朝向正确，四角完整', max: 1, capture: 'environment' },
    { key: 'headshot', name: '大头照 / 证件照', short: '大头照', hint: '正面免冠、纯色背景、五官清晰', max: 1, capture: 'user' },
    { key: 'insurance', name: '保险凭证', short: '保险', hint: '电子保单截图或保单照片，可多张', max: 5, capture: 'environment' },
    { key: 'medical', name: '体检报告', short: '体检报告', hint: '按页拍摄或从相册多选，顺序即 PDF 顺序', max: 12, capture: 'environment' }
  ];

  var state = {
    fields: { name: '', phone: '', team: '', note: '' },
    items: {}
  };

  var els = {};
  var saveTimer = null;

  /* ---------------- 工具 ---------------- */

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function nowParts() {
    var d = new Date();
    return {
      date: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
      time: pad(d.getHours()) + ':' + pad(d.getMinutes()),
      dateTime: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
        ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
    };
  }

  function toast(msg, ms) {
    var el = els.toast;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, ms || 2600);
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1048576).toFixed(2) + ' MB';
  }

  /* ---------------- IndexedDB 草稿 ---------------- */

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function dbPut(key, value) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(value, key);
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function dbGet(key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(DB_STORE, 'readonly');
        var req = tx.objectStore(DB_STORE).get(key);
        req.onsuccess = function () { db.close(); resolve(req.result); };
        req.onerror = function () { db.close(); reject(req.error); };
      });
    });
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 500);
  }

  function saveDraft() {
    var snapshot = { fields: Object.assign({}, state.fields), items: {}, savedAt: Date.now() };
    SLOTS.forEach(function (s) {
      snapshot.items[s.key] = (state.items[s.key] || []).map(function (it) {
        return { id: it.id, blob: it.blob, w: it.w, h: it.h, rot: it.rot, thumb: it.thumb };
      });
    });
    return dbPut('draft', snapshot).catch(function (e) {
      console.warn('草稿保存失败', e);
    });
  }

  function restoreDraft() {
    return dbGet('draft').then(function (draft) {
      if (!draft) return;
      state.fields = Object.assign(state.fields, draft.fields || {});
      SLOTS.forEach(function (s) {
        state.items[s.key] = ((draft.items || {})[s.key] || []).filter(function (it) { return it && it.blob; });
      });
    }).catch(function (e) { console.warn('草稿读取失败', e); });
  }

  /* ---------------- 图片处理 ---------------- */

  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片无法解码，可能是 HEIC 等格式')); };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) {
        canvas.toBlob(function (b) { resolve(b); }, type, quality);
      } else {
        var data = canvas.toDataURL(type, quality);
        var bin = atob(data.split(',')[1]);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        resolve(new Blob([arr], { type: type }));
      }
    });
  }

  function fitSize(w, h, maxSide) {
    var scale = Math.min(1, maxSide / Math.max(w, h));
    return { w: Math.round(w * scale), h: Math.round(h * scale) };
  }

  function makeThumb(srcCanvas) {
    var size = fitSize(srcCanvas.width, srcCanvas.height, 420);
    var c = document.createElement('canvas');
    c.width = size.w;
    c.height = size.h;
    c.getContext('2d').drawImage(srcCanvas, 0, 0, size.w, size.h);
    return c.toDataURL('image/jpeg', 0.72);
  }

  function fileToItem(file) {
    return loadImage(file).then(function (res) {
      var img = res.img;
      var iw = img.naturalWidth || img.width;
      var ih = img.naturalHeight || img.height;
      var size = fitSize(iw, ih, MAX_SIDE);
      var c = document.createElement('canvas');
      c.width = size.w;
      c.height = size.h;
      var g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, size.w, size.h);
      g.drawImage(img, 0, 0, size.w, size.h);
      URL.revokeObjectURL(res.url);
      var thumb = makeThumb(c);
      return canvasToBlob(c, 'image/jpeg', 0.86).then(function (blob) {
        return { id: uid(), blob: blob, w: size.w, h: size.h, rot: 0, thumb: thumb };
      });
    });
  }

  function addFiles(slotKey, fileList) {
    var slot = SLOTS.filter(function (s) { return s.key === slotKey; })[0];
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) {
      return !f.type || f.type.indexOf('image/') === 0;
    });
    if (!files.length) { toast('请选择图片文件'); return; }

    var list = state.items[slotKey] || (state.items[slotKey] = []);
    var room = slot.max - list.length;
    if (room <= 0) { toast(slot.name + '最多 ' + slot.max + ' 张，请先删除再添加'); return; }
    if (files.length > room) {
      toast(slot.name + '最多 ' + slot.max + ' 张，已保留前 ' + room + ' 张');
      files = files.slice(0, room);
    }

    var pending = files.map(function (f) {
      return fileToItem(f).catch(function (e) {
        console.warn(e);
        toast('有图片无法读取：' + (f.name || '') + '（HEIC 请用系统「照片」导出为 JPG）', 4200);
        return null;
      });
    });

    return Promise.all(pending).then(function (results) {
      results.filter(Boolean).forEach(function (item) { list.push(item); });
      renderSlot(slotKey);
      scheduleSave();
      updateProgress();
    });
  }

  /* ---------------- 界面渲染 ---------------- */

  function buildSlotCards() {
    els.slots.innerHTML = SLOTS.map(function (s, n) {
      return '' +
        '<section class="card slot" data-slot="' + s.key + '">' +
          '<div class="slot-head">' +
            '<div class="slot-title">' +
              '<h3><span class="idx">' + 'ABCDE'.charAt(n) + '</span>' + s.name + '<span class="req">必填</span></h3>' +
              '<p class="hint">' + s.hint + '</p>' +
            '</div>' +
            '<span class="count" data-count>0/' + s.max + '</span>' +
          '</div>' +
          '<div class="thumbs" data-thumbs></div>' +
          '<div class="actions">' +
            '<button type="button" class="btn ghost" data-act="camera">拍照</button>' +
            '<button type="button" class="btn ghost" data-act="album">从相册选择</button>' +
          '</div>' +
          '<input type="file" accept="image/*" capture="' + s.capture + '" data-input="camera" hidden>' +
          '<input type="file" accept="image/*" multiple data-input="album" hidden>' +
        '</section>';
    }).join('');

    els.slots.querySelectorAll('.slot').forEach(function (card) {
      var key = card.getAttribute('data-slot');
      var camInput = card.querySelector('[data-input="camera"]');
      var albumInput = card.querySelector('[data-input="album"]');

      card.querySelector('[data-act="camera"]').addEventListener('click', function () {
        camInput.value = '';
        camInput.click();
      });
      card.querySelector('[data-act="album"]').addEventListener('click', function () {
        albumInput.value = '';
        albumInput.click();
      });
      camInput.addEventListener('change', function () {
        if (camInput.files && camInput.files.length) addFiles(key, camInput.files);
      });
      albumInput.addEventListener('change', function () {
        if (albumInput.files && albumInput.files.length) addFiles(key, albumInput.files);
      });

      card.addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-act]');
        if (!btn) return;
        var act = btn.getAttribute('data-act');
        if (act === 'camera' || act === 'album') return;
        var id = btn.closest('[data-id]').getAttribute('data-id');
        var list = state.items[key] || [];
        var idx = list.findIndex(function (it) { return it.id === id; });
        if (idx < 0) return;
        if (act === 'del') {
          list.splice(idx, 1);
        } else if (act === 'rot') {
          list[idx].rot = ((list[idx].rot || 0) + 90) % 360;
          rotateThumb(list[idx]);
        } else if (act === 'left' && idx > 0) {
          var t = list[idx - 1]; list[idx - 1] = list[idx]; list[idx] = t;
        } else if (act === 'right' && idx < list.length - 1) {
          var t2 = list[idx + 1]; list[idx + 1] = list[idx]; list[idx] = t2;
        }
        renderSlot(key);
        scheduleSave();
      });
    });
  }

  // 旋转缩略图：直接重绘，避免 CSS 旋转导致溢出
  function rotateThumb(item) {
    loadImage(item.blob).then(function (res) {
      var src = document.createElement('canvas');
      src.width = item.w;
      src.height = item.h;
      src.getContext('2d').drawImage(res.img, 0, 0, item.w, item.h);
      URL.revokeObjectURL(res.url);
      var rotated = rotateCanvas(src, item.rot);
      item.thumb = makeThumb(rotated);
      var img = document.querySelector('[data-id="' + item.id + '"] img');
      if (img) img.src = item.thumb;
    }).catch(function () {});
  }

  function rotateCanvas(src, rot) {
    rot = ((rot || 0) % 360 + 360) % 360;
    if (!rot) return src;
    var c = document.createElement('canvas');
    var sw = src.width, sh = src.height;
    if (rot % 180 === 0) { c.width = sw; c.height = sh; }
    else { c.width = sh; c.height = sw; }
    var g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate(rot * Math.PI / 180);
    g.drawImage(src, -sw / 2, -sh / 2);
    return c;
  }

  function renderSlot(key) {
    var card = els.slots.querySelector('[data-slot="' + key + '"]');
    if (!card) return;
    var slot = SLOTS.filter(function (s) { return s.key === key; })[0];
    var list = state.items[key] || [];
    card.querySelector('[data-count]').textContent = list.length + '/' + slot.max;
    card.classList.toggle('has-item', list.length > 0);

    var box = card.querySelector('[data-thumbs]');
    if (!list.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = list.map(function (it, i) {
      var reorder = list.length > 1
        ? '<button type="button" class="mini" data-act="left" title="前移" ' + (i === 0 ? 'disabled' : '') + '>‹</button>' +
          '<button type="button" class="mini" data-act="right" title="后移" ' + (i === list.length - 1 ? 'disabled' : '') + '>›</button>'
        : '';
      return '' +
        '<div class="thumb" data-id="' + it.id + '">' +
          '<img src="' + it.thumb + '" alt="">' +
          '<span class="badge">' + (i + 1) + '</span>' +
          '<div class="tools">' +
            '<button type="button" class="mini" data-act="rot" title="旋转90°">↻</button>' +
            reorder +
            '<button type="button" class="mini danger" data-act="del" title="删除">×</button>' +
          '</div>' +
        '</div>';
    }).join('');
  }

  function renderAll() {
    SLOTS.forEach(function (s) { renderSlot(s.key); });
    Object.keys(state.fields).forEach(function (k) {
      var input = document.querySelector('[data-field="' + k + '"]');
      if (input) input.value = state.fields[k] || '';
    });
    updateProgress();
  }

  function updateProgress() {
    var done = SLOTS.filter(function (s) {
      return (state.items[s.key] || []).length > 0;
    }).length;
    if (els.pips) {
      els.pips.innerHTML = SLOTS.map(function (s) {
        return '<i class="' + ((state.items[s.key] || []).length ? 'on' : '') + '"></i>';
      }).join('');
    }
    els.progress.textContent = done + ' / 5 项已备';
    els.progress.classList.toggle('ok', done === 5);
  }

  /* ---------------- A4 页面绘制 ---------------- */

  function newPage() {
    var c = document.createElement('canvas');
    c.width = A4.w;
    c.height = A4.h;
    var g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, A4.w, A4.h);
    return { canvas: c, g: g };
  }

  function setFont(g, size, weight) {
    g.font = (weight || 400) + ' ' + size + 'px "PingFang SC","Microsoft YaHei","Hiragino Sans GB",' +
      '-apple-system,"Helvetica Neue",Arial,sans-serif';
  }

  function wrapText(g, text, maxWidth) {
    var lines = [];
    var cur = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch === '\n') { lines.push(cur); cur = ''; continue; }
      if (g.measureText(cur + ch).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    lines.push(cur);
    var noLead = '，。、；：？！）》】”’%';
    for (var k = 1; k < lines.length; k++) {
      while (lines[k] && noLead.indexOf(lines[k][0]) >= 0) {
        lines[k - 1] += lines[k][0];
        lines[k] = lines[k].slice(1);
      }
    }
    return lines.filter(function (l) { return l; });
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function renderCover(fields, counts) {
    var p = newPage(), g = p.g;
    var t = nowParts();
    g.fillStyle = '#0f3323';
    g.fillRect(0, 0, A4.w, 380);
    g.fillStyle = '#b8862c';
    g.fillRect(0, 380, A4.w, 5);

    g.fillStyle = '#f6f1e2';
    setFont(g, 66, 700);
    g.fillText('队员报名材料', M, 160);
    setFont(g, 31, 400);
    g.fillStyle = 'rgba(246,241,226,0.86)';
    g.fillText('陇超 · 金昌队选拔', M, 226);
    setFont(g, 26, 400);
    g.fillStyle = 'rgba(246,241,226,0.64)';
    g.fillText('身份证 · 大头照 · 保险凭证 · 体检报告', M, 292);
    g.fillText('生成时间  ' + t.dateTime, M, 346);

    var y = 470;
    var rows = [
      ['姓名', fields.name || '—'],
      ['联系电话', fields.phone || '—'],
      ['所属队伍 / 单位', fields.team || '—']
    ];
    rows.forEach(function (r) {
      setFont(g, 28, 400);
      g.fillStyle = '#8a8270';
      g.fillText(r[0], M, y);
      setFont(g, 44, 600);
      g.fillStyle = '#16221c';
      g.fillText(r[1], M + 300, y);
      y += 78;
    });

    y += 24;
    g.strokeStyle = '#d9d2c1';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(M, y);
    g.lineTo(A4.w - M, y);
    g.stroke();

    y += 64;
    setFont(g, 38, 700);
    g.fillStyle = '#16221c';
    g.fillText('材料清单', M, y);
    y += 56;

    SLOTS.forEach(function (s) {
      var n = counts[s.key] || 0;
      setFont(g, 32, 400);
      g.fillStyle = n > 0 ? '#1a4f35' : '#c9c2b0';
      g.fillText(n > 0 ? '✓' : '○', M, y);
      g.fillStyle = '#3c463f';
      g.fillText(s.name, M + 62, y);
      g.fillStyle = '#7a7363';
      var label = n > 0 ? n + ' 张' : '未提供';
      g.textAlign = 'right';
      g.fillText(label, A4.w - M, y);
      g.textAlign = 'left';
      y += 66;
    });

    if (fields.note) {
      y += 28;
      setFont(g, 28, 400);
      g.fillStyle = '#8a8270';
      g.fillText('备注', M, y);
      y += 44;
      setFont(g, 32, 400);
      g.fillStyle = '#3c463f';
      wrapText(g, fields.note, A4.w - 2 * M).forEach(function (line) {
        g.fillText(line, M, y);
        y += 48;
      });
    }

    g.fillStyle = '#f4f0e5';
    g.fillRect(0, A4.h - 150, A4.w, 150);
    setFont(g, 26, 400);
    g.fillStyle = '#8a8270';
    g.fillText('本文件由网页在本地浏览器生成，材料不会上传服务器。', M, A4.h - 78);
    return p.canvas;
  }

  function renderDocPage(opts) {
    var p = newPage(), g = p.g;
    var t = nowParts();

    setFont(g, 50, 700);
    g.fillStyle = '#16221c';
    g.fillText(opts.slotName, M, 150);

    if (opts.total > 1) {
      setFont(g, 30, 400);
      g.fillStyle = '#b8862c';
      g.textAlign = 'right';
      g.fillText('第 ' + opts.index + ' / ' + opts.total + ' 张', A4.w - M, 150);
      g.textAlign = 'left';
    }

    setFont(g, 30, 400);
    g.fillStyle = '#7a7363';
    var sub = (opts.fields.name || '未填写姓名') + (opts.fields.team ? ' · ' + opts.fields.team : '');
    g.fillText(sub, M, 212);

    g.strokeStyle = '#d9d2c1';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(M, 250);
    g.lineTo(A4.w - M, 250);
    g.stroke();

    var top = 300;
    var bottom = A4.h - 190;
    var maxW = A4.w - 2 * M;
    var maxH = bottom - top;

    var src = rotateCanvas(opts.image, opts.rot || 0);
    var s = Math.min(maxW / src.width, maxH / src.height);
    var dw = src.width * s, dh = src.height * s;

    var pad = 26;
    var boxW = Math.min(maxW, dw + pad * 2);
    var boxH = Math.min(maxH, dh + pad * 2);
    var boxX = (A4.w - boxW) / 2;
    var boxY = top + (maxH - boxH) / 2;

    g.fillStyle = '#f4f0e5';
    roundRect(g, boxX, boxY, boxW, boxH, 10);
    g.fill();

    var ix = boxX + (boxW - dw) / 2;
    var iy = boxY + (boxH - dh) / 2;
    g.drawImage(src, ix, iy, dw, dh);

    g.strokeStyle = '#d9d2c1';
    g.lineWidth = 2;
    g.strokeRect(ix - 2, iy - 2, dw + 4, dh + 4);

    g.strokeStyle = '#d9d2c1';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(M, A4.h - 150);
    g.lineTo(A4.w - M, A4.h - 150);
    g.stroke();

    setFont(g, 26, 400);
    g.fillStyle = '#8a8270';
    g.fillText((opts.fields.name || '') + ' · ' + t.dateTime, M, A4.h - 96);
    g.textAlign = 'right';
    g.fillText('第 ' + opts.pageNo + ' / ' + opts.pageTotal + ' 页', A4.w - M, A4.h - 96);
    g.textAlign = 'left';

    return p.canvas;
  }

  /* ---------------- 生成 PDF ---------------- */

  function validate() {
    var missing = [];
    if (!state.fields.name.trim()) missing.push('姓名');
    SLOTS.forEach(function (s) {
      if (!(state.items[s.key] || []).length) missing.push(s.name);
    });
    return missing;
  }

  function canvasToJpegBytes(canvas) {
    return canvasToBlob(canvas, 'image/jpeg', 0.82).then(function (blob) {
      return blob.arrayBuffer().then(function (buf) {
        return { jpeg: new Uint8Array(buf), width: canvas.width, height: canvas.height };
      });
    });
  }

  function setBusy(on, text) {
    els.busy.classList.toggle('show', !!on);
    if (text) els.busyText.textContent = text;
  }

  function generatePdf() {
    var missing = validate();
    if (missing.length) {
      toast('还缺少：' + missing.join('、'), 3600);
      var first = SLOTS.filter(function (s) { return !(state.items[s.key] || []).length; })[0];
      var target = first ? els.slots.querySelector('[data-slot="' + first.key + '"]') : els.slots;
      if (!state.fields.name.trim()) target = els.infoCard;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    var counts = {};
    var total = 1;
    SLOTS.forEach(function (s) {
      counts[s.key] = (state.items[s.key] || []).length;
      total += counts[s.key];
    });

    var t = nowParts();
    var pages = [];           // Promise<'jpeg bytes'> 列表，Promise.all 保证顺序
    var seq = Promise.resolve();
    var pageNo = 1;

    setBusy(true, '正在排版 1 / ' + total + ' 页…');
    pages.push(canvasToJpegBytes(renderCover(state.fields, counts)));

    SLOTS.forEach(function (slot) {
      var list = state.items[slot.key] || [];
      list.forEach(function (item, i) {
        var thisPage = ++pageNo;
        seq = seq.then(function () {
          setBusy(true, '正在排版 ' + thisPage + ' / ' + total + ' 页…');
          return loadImage(item.blob).then(function (res) {
            var canvas = renderDocPage({
              slotName: slot.name,
              index: i + 1,
              total: list.length,
              fields: state.fields,
              image: res.img,
              rot: item.rot || 0,
              pageNo: thisPage,
              pageTotal: total
            });
            URL.revokeObjectURL(res.url);
            pages.push(canvasToJpegBytes(canvas));
          });
        });
      });
    });

    return seq
      .then(function () {
        setBusy(true, '正在生成 PDF…');
        return Promise.all(pages);
      })
      .then(function (resolved) {
        var blob = window.buildPdf(resolved);
        var name = (state.fields.name || '队员').replace(/[\\/:*?"<>|\s]/g, '') || '队员';
        var filename = '队员材料_' + name + '_' + t.date + '.pdf';
        showResult(blob, filename, total);
        downloadBlob(blob, filename);
        setBusy(false);
      })
      .catch(function (err) {
        console.error(err);
        setBusy(false);
        toast('生成失败：' + (err && err.message ? err.message : '未知错误'), 4000);
      });
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 120000);
  }

  function showResult(blob, filename, pages) {
    window.__lastPdf = blob;          // 供自动化测试读取
    window.__lastPdfName = filename;
    els.result.classList.add('show');
    els.resultInfo.innerHTML = '<strong>' + filename + '</strong><br>' +
      pages + ' 页 · ' + fmtSize(blob.size) + ' · 已开始下载';
    els.btnDownload.onclick = function () { downloadBlob(blob, filename); };

    var canShare = navigator.canShare && typeof File !== 'undefined';
    var file = null;
    if (canShare) {
      try { file = new File([blob], filename, { type: 'application/pdf' }); } catch (e) { file = null; }
    }
    if (file && navigator.canShare({ files: [file] })) {
      els.btnShare.hidden = false;
      els.btnShare.onclick = function () {
        navigator.share({ files: [file], title: filename }).catch(function () {});
      };
    } else {
      els.btnShare.hidden = true;
    }
  }

  /* ---------------- 初始化 ---------------- */

  function cacheEls() {
    els.slots = $('#slots');
    els.progress = $('#progress');
    els.toast = $('#toast');
    els.busy = $('#busy');
    els.busyText = $('#busy-text');
    els.result = $('#result');
    els.resultInfo = $('#result-info');
    els.btnDownload = $('#btn-download');
    els.btnShare = $('#btn-share');
    els.infoCard = $('#info-card');
    els.btnGenerate = $('#btn-generate');
    els.pips = $('#pips');
  }

  function bindFields() {
    document.querySelectorAll('[data-field]').forEach(function (input) {
      input.addEventListener('input', function () {
        state.fields[input.getAttribute('data-field')] = input.value;
        scheduleSave();
      });
    });
  }

  function init() {
    cacheEls();
    buildSlotCards();
    bindFields();
    restoreDraft().then(function () {
      renderAll();
      if (state.fields.name || Object.keys(state.items).some(function (k) { return (state.items[k] || []).length; })) {
        toast('已恢复上次未提交的内容', 2200);
      }
    });

    els.btnGenerate.addEventListener('click', generatePdf);

    var btnCopy = $('#btn-copy-link');
    if (btnCopy) {
      btnCopy.addEventListener('click', function () {
        var url = location.href.split('#')[0];
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).then(function () {
            toast('链接已复制，发给队员即可');
          }).catch(function () { window.prompt('复制本页链接', url); });
        } else {
          window.prompt('复制本页链接', url);
        }
      });
    }

    $('#btn-clear').addEventListener('click', function () {
      if (!confirm('确定清空所有已填写的内容和照片？')) return;
      state.fields = { name: '', phone: '', team: '', note: '' };
      state.items = {};
      document.querySelectorAll('[data-field]').forEach(function (i) { i.value = ''; });
      renderAll();
      dbPut('draft', null).catch(function () {});
      els.result.classList.remove('show');
      toast('已清空');
    });

    $('#btn-close-result').addEventListener('click', function () {
      els.result.classList.remove('show');
    });

    els.result.addEventListener('click', function (e) {
      if (e.target === els.result) els.result.classList.remove('show');
    });

    // 暴露给测试页
    window.__teamDocs = {
      renderCover: renderCover,
      renderDocPage: renderDocPage,
      state: state,
      SLOTS: SLOTS,
      generatePdf: generatePdf,
      fileToItem: fileToItem,
      addFiles: addFiles,
      saveDraft: saveDraft,
      restoreDraft: restoreDraft
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
