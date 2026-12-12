/**
 * The phone page. Deliberately one self-contained document - no build step,
 * no assets to package, and nothing to cache-bust across app versions. It only
 * mirrors answers; there is no audio, screen, or question input in this
 * prototype.
 */
export function phonePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0b1220">
<title>SmartIDE · phone mirror</title>
<style>
  :root {
    --bg: #0e1116;
    --panel: rgba(19, 23, 32, 0.72);
    --line: rgba(255, 255, 255, 0.09);
    --text: #e8ebf1;
    --muted: #8d95a5;
    --accent: #5f7cf7;
    --ok: #3ddc97;
    --bad: #ff6b6b;
    --code: #f0f4ff;
    --mono: 'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace;
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    background: linear-gradient(180deg, #11141b 0%, #0b0d12 100%) fixed;
    color: var(--text);
    font: 15px/1.55 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, sans-serif;
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  }
  header {
    position: sticky; top: 0; z-index: 2;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 11px 14px;
    background: rgba(14, 17, 22, 0.88);
    backdrop-filter: blur(24px) saturate(140%);
    border-bottom: 1px solid var(--line);
  }
  .brand {
    display: flex; align-items: center; gap: 8px;
    font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase;
  }
  .brand .sub {
    color: var(--muted); font-size: 12px; font-weight: 500;
    letter-spacing: 0; text-transform: none;
  }
  .dot {
    flex: none; width: 8px; height: 8px; border-radius: 50%;
    background: var(--bad); box-shadow: 0 0 0 4px rgba(255,107,107,.12);
  }
  .dot.on { background: var(--ok); box-shadow: 0 0 0 4px rgba(61,220,151,.12); }
  main { padding: 14px; max-width: 720px; margin: 0 auto; }
  .status { color: var(--muted); font-size: 12px; margin: 2px 2px 12px; }
  .question {
    max-width: 88%;
    margin: 0 0 14px auto;
    padding: 8px 11px;
    color: var(--text);
    font-size: 14px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    background: rgba(95, 124, 247, 0.14);
    border: 1px solid rgba(95, 124, 247, 0.3);
    border-radius: 10px 10px 3px 10px;
  }
  .question .tag {
    display: block; margin-bottom: 3px;
    font-size: 9px; font-weight: 600; letter-spacing: .12em;
    text-transform: uppercase; color: #8ea4ff;
  }
  .answer {
    padding: 2px;
    font-size: 16px;
    line-height: 1.6;
    word-break: break-word;
  }
  .answer p { margin: 0 0 10px; white-space: pre-wrap; }
  .answer p:last-child { margin-bottom: 0; }
  .answer .placeholder { color: var(--muted); font-size: 15px; }
  .answer strong { color: #fff; }
  .answer code {
    font-family: var(--mono);
    font-size: .86em;
    padding: 1px 4px;
    color: var(--code);
    background: rgba(255, 255, 255, 0.07);
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  .answer pre {
    margin: 10px 0;
    padding: 12px;
    overflow-x: auto;
    background: #07090d;
    border: 1px solid var(--line);
    border-radius: 10px;
  }
  .answer pre code {
    padding: 0; border: 0; background: none;
    font-size: 13px; line-height: 1.5; white-space: pre; color: #d7e0f5;
  }
  .caret {
    display: inline-block; width: 7px; height: 1em; margin-left: 2px;
    vertical-align: -2px; background: var(--accent);
    animation: blink 1s steps(1) infinite;
  }
  @keyframes blink { 50% { opacity: 0; } }
  footer {
    max-width: 720px; margin: 0 auto; padding: 8px 14px calc(22px + env(safe-area-inset-bottom));
    display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
    border-top: 1px solid rgba(255, 255, 255, 0.04);
    color: var(--muted); font-size: 11px;
  }
  button {
    appearance: none;
    font: inherit; font-size: 12px; font-weight: 600;
    color: var(--text);
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--line);
    border-radius: 7px;
    padding: 6px 10px;
  }
  button:hover { background: rgba(255, 255, 255, 0.09); }
  button:active { transform: scale(.98); }
  a { color: var(--accent); }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span id="dot" class="dot" role="status" aria-label="connection status"></span>
    SmartIDE <span class="sub">phone mirror</span>
  </div>
</header>
<main>
  <div id="status" class="status">Connecting…</div>
  <div id="question" class="question" hidden>
    <span class="tag">Question</span>
    <span id="question-text"></span>
  </div>
  <article id="answer" class="answer"><p class="placeholder">Answers appear here when SmartIDE streams them.</p></article>
</main>
<footer>
  <button id="copy" type="button">Copy answer</button>
  <span>LAN only · answers only · prototype</span>
  <a id="ca" href="#" hidden>install certificate</a>
</footer>
<script>
(function () {
  'use strict';

  var dot = document.getElementById('dot');
  var statusEl = document.getElementById('status');
  var questionEl = document.getElementById('question');
  var questionTextEl = document.getElementById('question-text');
  var answerEl = document.getElementById('answer');
  var copyBtn = document.getElementById('copy');
  var caLink = document.getElementById('ca');

  var raw = '';
  var answerId = null;
  var socket = null;
  var retry = 0;
  var stopped = false;

  function setStatus(text, connected) {
    statusEl.textContent = text;
    dot.className = connected ? 'dot on' : 'dot';
  }

  function escapeHtml(value) {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function render(text, streaming) {
    var parts = String(text).split('\\u0060\\u0060\\u0060');
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        var body = parts[i];
        var newline = body.indexOf('\\n');
        if (newline >= 0) body = body.slice(newline + 1);
        body = body.replace(/\\n$/, '');
        out += '<pre><code>' + escapeHtml(body) + '</code></pre>';
      } else {
        out += escapeHtml(parts[i])
          .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
          .replace(/\\u0060([^\\u0060]+)\\u0060/g, '<code>$1</code>');
      }
    }
    return (out || '<p class="placeholder">Answers appear here when SmartIDE streams them.</p>') +
      (streaming ? '<span class="caret"></span>' : '');
  }

  function nearBottom() {
    return window.innerHeight + window.scrollY > document.body.scrollHeight - 180;
  }

  function showAnswer(text, stick, streaming) {
    var follow = stick !== false && nearBottom();
    raw = text;
    answerEl.innerHTML = render(text, Boolean(streaming));
    if (follow) window.scrollTo(0, document.body.scrollHeight);
  }

  function setQuestion(question) {
    if (question) {
      questionEl.hidden = false;
      questionTextEl.textContent = question;
    } else {
      questionEl.hidden = true;
      questionTextEl.textContent = '';
    }
  }

  function connect() {
    if (stopped) return;
    var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    socket = new WebSocket(scheme + location.host + '/ws');

    socket.onopen = function () {
      retry = 0;
      setStatus('Connected', true);
      socket.send(JSON.stringify({ type: 'hello', protocol: 1 }));
    };

    socket.onmessage = function (event) {
      var message;
      try { message = JSON.parse(String(event.data)); } catch (error) { return; }

      if (message.type === 'hello.ack') {
        setStatus('Connected', true);
        return;
      }
      if (message.type === 'status') {
        var state = message.state || 'idle';
        setStatus('Connected · ' + state, state !== 'error');
        return;
      }
      if (message.type === 'answer.snapshot') {
        answerId = message.id;
        setQuestion(message.question);
        showAnswer(message.text || '', false, message.streaming);
        setStatus('Connected · ' + (message.streaming ? 'streaming' : 'idle'), true);
        return;
      }
      if (message.type === 'answer.start') {
        answerId = message.id;
        raw = '';
        setQuestion(message.question);
        showAnswer('', true, true);
        setStatus('Connected · thinking', true);
        return;
      }
      if (message.type === 'answer.delta') {
        if (answerId && message.id !== answerId) return;
        showAnswer(raw + (message.text || ''), true, true);
        setStatus('Connected · streaming', true);
        return;
      }
      if (message.type === 'answer.end') {
        if (answerId) showAnswer(raw, false, false);
        setStatus(message.aborted ? 'Connected · stopped' : 'Connected · idle', true);
        return;
      }
      if (message.type === 'answer.error') {
        showAnswer(raw + '\\n\\n' + (message.message || 'SmartIDE reported an error.'), true, false);
        setStatus('SmartIDE error', false);
        return;
      }
    };

    socket.onclose = function (event) {
      socket = null;
      if (event.code === 4001) {
        stopped = true;
        setStatus('Pairing expired. In SmartIDE open Settings and scan a new code.', false);
        return;
      }
      if (event.code === 4002) {
        stopped = true;
        setStatus('This app version speaks an older phone protocol. Update SmartIDE.', false);
        return;
      }
      setStatus(retry >= 2
        ? 'Not paired, or SmartIDE is unreachable. Scan a code from SmartIDE Settings.'
        : 'Reconnecting…', false);
      var delay = Math.min(1000 * Math.pow(1.7, retry++), 8000);
      window.setTimeout(connect, delay);
    };

    socket.onerror = function () {
      setStatus('Not connected — still trying.', false);
    };
  }

  copyBtn.addEventListener('click', function () {
    if (!raw) return;
    var done = function () {
      copyBtn.textContent = 'Copied';
      window.setTimeout(function () { copyBtn.textContent = 'Copy answer'; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(raw).then(done, function () {});
    } else {
      // Before the CA is trusted the page is not a secure context, and
      // navigator.clipboard is undefined.
      var area = document.createElement('textarea');
      area.value = raw;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch (error) { /* selection still works */ }
      document.body.removeChild(area);
      done();
    }
  });

  pair();

  function pair() {
    var params = new URLSearchParams(location.hash.slice(1));
    var token = params.get('t');
    if (!token) {
      fetch('/session')
        .then(function (response) { return response.json(); })
        .then(function (body) {
          if (body && body.paired) {
            connect();
          } else {
            stopped = true;
            setStatus('No paired session. In SmartIDE open Settings and scan a pairing code.', false);
          }
        })
        .catch(function () {
          stopped = true;
          setStatus('Could not reach SmartIDE. Is this phone on the same Wi-Fi?', false);
        });
      return;
    }
    history.replaceState(null, '', location.pathname + location.search);
    setStatus('Pairing…', false);
    fetch('/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: token })
    })
      .then(function (response) {
        return response.json().then(function (body) { return { ok: response.ok, body: body }; });
      })
      .then(function (result) {
        if (result.ok) {
          connect();
          return;
        }
        stopped = true;
        var reason = result.body && result.body.reason;
        if (reason === 'rate_limited') {
          setStatus('Too many attempts. Wait a minute, then press Show pairing code in SmartIDE Settings.', false);
        } else if (reason === 'expired' || reason === 'used' || reason === 'unknown') {
          setStatus('This pairing code expired or was already used. Press Show pairing code in SmartIDE Settings and scan the new QR.', false);
        } else {
          setStatus('Pairing failed. Press Show pairing code in SmartIDE Settings and scan the new QR.', false);
        }
      })
      .catch(function () {
        setStatus('Could not reach SmartIDE. Is this phone on the same Wi-Fi?', false);
      });
  }

  if (location.protocol === 'https:') {
    caLink.href = 'http://' + location.hostname + ':18080/ca.crt';
    caLink.hidden = false;
  }
})();
</script>
</body>
</html>`
}
