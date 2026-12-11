'use strict';

const sanitizeHtml = require('sanitize-html');

const ALLOWED_TAGS = sanitizeHtml.defaults.allowedTags.concat([
  'img', 'style', 'font', 'center', 'span', 'div', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'colgroup', 'col', 'caption', 'u', 's', 'strike', 'small', 'big', 'sup', 'sub', 'hr', 'br', 'section',
  'header', 'footer', 'article', 'figure', 'figcaption', 'picture', 'source', 'mark', 'del', 'ins'
]);

const COMMON_ATTRS = ['style', 'class', 'id', 'dir', 'lang', 'align', 'valign', 'width', 'height', 'bgcolor',
  'color', 'border', 'title', 'role'];

const OPTIONS = {
  allowedTags: ALLOWED_TAGS,
  allowVulnerableTags: true, // <style> is needed for real-world email layout; scripts never run (sandbox + CSP)
  allowedAttributes: {
    '*': COMMON_ATTRS,
    a: ['href', 'name', 'target', ...COMMON_ATTRS],
    img: ['src', 'alt', 'width', 'height', ...COMMON_ATTRS],
    font: ['face', 'size', 'color', ...COMMON_ATTRS],
    table: ['cellpadding', 'cellspacing', 'background', ...COMMON_ATTRS],
    td: ['colspan', 'rowspan', 'nowrap', 'background', ...COMMON_ATTRS],
    th: ['colspan', 'rowspan', 'nowrap', 'background', ...COMMON_ATTRS],
    col: ['span', ...COMMON_ATTRS],
    source: ['srcset', 'media', 'type']
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel', 'cid', 'data'],
  allowedSchemesByTag: { img: ['http', 'https', 'cid', 'data'], source: ['http', 'https', 'data'] },
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'textarea', 'noscript', 'title', 'head', 'iframe', 'object', 'embed', 'applet', 'form', 'svg', 'math'],
  transformTags: {
    a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } })
  }
};

const REMOTE_RE = /(<img[^>]+src\s*=\s*["']?\s*https?:)|(url\(\s*["']?\s*https?:)|(<source[^>]+srcset\s*=\s*["']?\s*https?:)|(background\s*=\s*["']?\s*https?:)/gi;

function countRemote(html) {
  const m = String(html || '').match(REMOTE_RE);
  return m ? m.length : 0;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Plain text -> safe HTML with clickable links and preserved line breaks. */
function textToHtml(text) {
  const escaped = escapeHtml(text);
  const linked = escaped.replace(/\bhttps?:\/\/[^\s<>"')]+/g, url => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  return `<div style="white-space:pre-wrap;word-wrap:break-word">${linked}</div>`;
}

/**
 * Sanitize an email's HTML for display.
 * @param {string} html
 * @param {Array<{cid?:string, contentType:string, content:Buffer}>} attachments inline parts to embed for cid: links
 * @returns {{html:string, remoteCount:number}}
 */
function sanitizeEmail(html, attachments = []) {
  let clean = sanitizeHtml(String(html || ''), OPTIONS);
  const byCid = new Map();
  for (const a of attachments) {
    if (a && a.cid && a.content) byCid.set(String(a.cid).replace(/^<|>$/g, '').toLowerCase(), a);
  }
  if (byCid.size) {
    clean = clean.replace(/cid:([^"'\s)>]+)/gi, (whole, id) => {
      const a = byCid.get(decodeURIComponent(id).toLowerCase());
      if (!a || !/^image\//i.test(a.contentType || '')) return whole;
      return `data:${a.contentType};base64,${Buffer.from(a.content).toString('base64')}`;
    });
  }
  return { html: clean, remoteCount: countRemote(clean) };
}

module.exports = { sanitizeEmail, textToHtml, escapeHtml, countRemote };
