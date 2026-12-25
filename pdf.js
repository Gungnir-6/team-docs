/* pdf.js —— 极简 PDF 生成器（零依赖）
 * 输入：[{ jpeg: Uint8Array, width, height }]，每项渲染为一页 A4（图片铺满、等比）
 * 输出：浏览器返回 Blob；Node 环境返回 Buffer
 */
(function (root) {
  'use strict';

  var A4_W = 595.28;
  var A4_H = 841.89;

  function toBytes(v) {
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v))) {
      return new Uint8Array(v.buffer ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v);
    }
    throw new TypeError('jpeg must be Uint8Array/ArrayBuffer');
  }

  function buildPdf(pages) {
    if (!pages || !pages.length) throw new Error('至少需要一页');
    var enc = new TextEncoder();
    var chunks = [];
    var len = 0;

    function put(data) {
      var u = typeof data === 'string' ? enc.encode(data) : data;
      chunks.push(u);
      len += u.length;
    }

    var offsets = [0];      // 1-based 对象偏移
    var objCount = 0;

    function beginObj(n) {
      objCount = n;
      offsets[n] = len;
      put(n + ' 0 obj\n');
    }
    function endObj() { put('\nendobj\n'); }

    put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

    /* 1 = Catalog，2 = Pages，之后每页 3 个对象（page / content / image） */
    beginObj(1);
    put('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    var kids = [];
    for (var i = 0; i < pages.length; i++) kids.push((3 + i * 3) + ' 0 R');

    beginObj(2);
    put('<< /Type /Pages /Count ' + pages.length + ' /Kids [' + kids.join(' ') + '] >>');
    endObj();

    for (var p = 0; p < pages.length; p++) {
      var page = pages[p];
      var jpeg = toBytes(page.jpeg);
      var iw = page.width, ih = page.height;
      var pageId = 3 + p * 3, contentId = pageId + 1, imageId = pageId + 2;

      var scale = Math.min(A4_W / iw, A4_H / ih);
      var w = iw * scale, h = ih * scale;
      var x = (A4_W - w) / 2, y = (A4_H - h) / 2;
      var content = 'q ' + w.toFixed(3) + ' 0 0 ' + h.toFixed(3) + ' ' +
        x.toFixed(3) + ' ' + y.toFixed(3) + ' cm /Im0 Do Q';

      beginObj(pageId);
      put('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + A4_W + ' ' + A4_H + '] ' +
        '/Resources << /XObject << /Im0 ' + imageId + ' 0 R >> >> ' +
        '/Contents ' + contentId + ' 0 R >>');
      endObj();

      beginObj(contentId);
      put('<< /Length ' + enc.encode(content).length + ' >>\nstream\n' + content + '\nendstream');
      endObj();

      beginObj(imageId);
      put('<< /Type /XObject /Subtype /Image /Width ' + iw + ' /Height ' + ih +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ' +
        '/Length ' + jpeg.length + ' >>\nstream\n');
      put(jpeg);
      put('\nendstream');
      endObj();
    }

    var xrefPos = len;
    var total = objCount + 1;
    var xref = 'xref\n0 ' + total + '\n0000000000 65535 f \n';
    for (var o = 1; o < total; o++) {
      xref += ('0000000000' + (offsets[o] || 0)).slice(-10) + ' 00000 n \n';
    }
    xref += 'trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n';
    put(xref);

    /* 合并分片 */
    var out = new Uint8Array(len), at = 0;
    for (var c = 0; c < chunks.length; c++) { out.set(chunks[c], at); at += chunks[c].length; }

    if (typeof Blob !== 'undefined') {
      return new Blob([out], { type: 'application/pdf' });
    }
    if (typeof Buffer !== 'undefined') return Buffer.from(out);
    return out;
  }

  root.buildPdf = buildPdf;
  if (typeof module !== 'undefined' && module.exports) module.exports = { buildPdf: buildPdf };
})(typeof self !== 'undefined' ? self : this);
