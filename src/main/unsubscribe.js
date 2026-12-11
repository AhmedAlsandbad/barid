'use strict';
// Reads a newsletter's List-Unsubscribe headers (RFC 2369 and RFC 8058 one-click).

/**
 * @param {{key:string,line:string}[]} headerLines raw header lines from mailparser
 * @returns {{http:string|null, mailto:string|null, oneClick:boolean}|null}
 */
function unsubscribeInfo(headerLines) {
  const get = name => {
    const hit = (headerLines || []).find(h => String(h.key).toLowerCase() === name);
    return hit ? String(hit.line).replace(/^[^:]*:\s*/, '').replace(/\r?\n[ \t]+/g, ' ') : '';
  };
  const value = get('list-unsubscribe');
  if (!value) return null;
  const links = [...value.matchAll(/<\s*([^>\s]+)\s*>/g)].map(m => m[1]);
  const http = links.find(u => /^https:\/\//i.test(u)) || null;
  const mailto = links.find(u => /^mailto:/i.test(u)) || null;
  if (!http && !mailto) return null;
  const oneClick = !!http && /List-Unsubscribe\s*=\s*One-Click/i.test(get('list-unsubscribe-post'));
  return { http, mailto, oneClick };
}

/** mailto:list@x.com?subject=unsubscribe -> { address, subject, body } */
function parseMailto(url) {
  const u = new URL(url);
  const address = decodeURIComponent(u.pathname).trim().toLowerCase();
  return { address, subject: u.searchParams.get('subject') || 'unsubscribe', body: u.searchParams.get('body') || 'unsubscribe' };
}

module.exports = { unsubscribeInfo, parseMailto };
