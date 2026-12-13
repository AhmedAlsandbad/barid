'use strict';
// Plain script that loads before the app itself. If the app's code can't even
// start (a broken file, so app.js never draws or shows its own help screen),
// show a simple screen instead of leaving the window empty.
(function () {
  var shown = false;
  function show(reason) {
    if (shown || window.__baridDrawn) return;
    shown = true;
    window.__baridDrawn = true;
    var api = window.barid;
    if (api && api.log) api.log('error', 'the app code never started: ' + reason);
    var box = document.createElement('div');
    box.setAttribute('style', 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font:14px -apple-system,system-ui,sans-serif;background:#fff;color:#1b1d22;text-align:center;padding:24px');
    var inner = document.createElement('div');
    var h = document.createElement('h1'); h.textContent = 'Barid couldn\u2019t open its window'; h.setAttribute('style', 'font-size:22px;margin:0 0 8px');
    var p = document.createElement('p'); p.textContent = 'Your email and accounts are safe. Try again, and if this keeps happening, send the log from Help \u203a Show Barid\u2019s Log.';
    var again = document.createElement('button'); again.textContent = 'Try again'; again.onclick = function () { location.reload(); };
    var showLog = document.createElement('button'); showLog.textContent = 'Show the log'; showLog.onclick = function () { if (api) api.showLog(); };
    again.setAttribute('style', 'margin:4px;padding:8px 14px'); showLog.setAttribute('style', 'margin:4px;padding:8px 14px');
    inner.append(h, p, again, showLog); box.appendChild(inner);
    document.body.appendChild(box);
    if (api && api.ready) api.ready();
  }
  // a broken file is reported here before app.js runs
  window.addEventListener('error', function (e) {
    if (window.__baridStarted) return;
    setTimeout(function () { if (!window.__baridStarted) show(e.message || 'script error'); }, 500);
  });
  // app.js starts within a moment; if it never does, say so
  setTimeout(function () { if (!window.__baridStarted) show('no start after 10 seconds'); }, 10000);
  // it started but never drew anything
  setTimeout(function () { show('no window after 25 seconds'); }, 25000);
})();
