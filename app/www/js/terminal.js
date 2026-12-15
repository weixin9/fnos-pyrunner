(function (global) {
  "use strict";

  var DARK_THEME = {
    background: "#111318",
    foreground: "#e5e7eb",
    cursor: "#60a5fa",
    cursorAccent: "#111318",
    selectionBackground: "rgba(96, 165, 250, 0.30)",
    selectionInactiveBackground: "rgba(148, 163, 184, 0.22)",
    black: "#1e222a",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#facc15",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#e5e7eb",
    brightBlack: "#64748b",
    brightRed: "#fca5a5",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#ffffff",
  };

  var LIGHT_THEME = {
    background: "#f8fafc",
    foreground: "#1e293b",
    cursor: "#2563eb",
    cursorAccent: "#f8fafc",
    selectionBackground: "rgba(37, 99, 235, 0.20)",
    selectionInactiveBackground: "rgba(100, 116, 139, 0.16)",
    black: "#1e293b",
    red: "#dc2626",
    green: "#16a34a",
    yellow: "#ca8a04",
    blue: "#2563eb",
    magenta: "#9333ea",
    cyan: "#0891b2",
    white: "#e2e8f0",
    brightBlack: "#64748b",
    brightRed: "#ef4444",
    brightGreen: "#22c55e",
    brightYellow: "#eab308",
    brightBlue: "#3b82f6",
    brightMagenta: "#a855f7",
    brightCyan: "#06b6d4",
    brightWhite: "#0f172a",
  };

  function getAppBase() {
    if (global.pyrunnerCommon && global.pyrunnerCommon.getAppBase) {
      return global.pyrunnerCommon.getAppBase();
    }
    var p = global.location.pathname || "/";
    if (p.endsWith("/index.html")) p = p.slice(0, -"/index.html".length);
    if (!p.endsWith("/")) p += "/";
    return p;
  }

  function apiFetch(apiPath, options) {
    if (global.pyrunnerCommon && global.pyrunnerCommon.apiFetch) {
      return global.pyrunnerCommon.apiFetch(apiPath, options);
    }
    var base = getAppBase();
    var p = String(apiPath || "").replace(/^\//, "");
    if (!p.startsWith("api/")) p = "api/" + p;
    return fetch(base + p, options);
  }

  function apiJson(apiPath, options) {
    return apiFetch(apiPath, options).then(function (r) {
      return r.ok
        ? r.json()
        : r.json().then(function (e) {
            return Promise.reject(new Error((e && e.error) || "HTTP " + r.status));
          });
    });
  }

  function buildWsUrl(kind, id, offset) {
    var proto = global.location.protocol === "https:" ? "wss:" : "ws:";
    var base = getAppBase();
    return (
      proto +
      "//" +
      global.location.host +
      base +
      "api/ws/" +
      encodeURIComponent(kind) +
      "/" +
      encodeURIComponent(id) +
      "?offset=" +
      encodeURIComponent(String(offset || 0))
    );
  }

  function createController(containerEl) {
    var term = null;
    var fitAddon = null;
    var resizeObserver = null;
    var fitTimer = null;
    var resizeSendTimer = null;

    var session = null; // { kind: "terminal"|"task", id, offset, interactive, finished, onStatus, onMeta }
    var ws = null;
    var wsOpened = false;
    var wsPingTimer = null;
    var httpPollTimer = null;
    var httpInFlight = false;
    var inputBuffer = "";
    var inputSending = false;
    var currentThemeMode = "dark";
    var lastSentSize = { cols: 0, rows: 0 };

    function ensureTerminal() {
      if (term) return term;
      if (!containerEl || !global.Terminal) return null;

      var isMobile = /Android|iPhone|iPad|iPod|Mobile|webOS/i.test(navigator.userAgent);
      term = new global.Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontSize: isMobile ? 12 : 13,
        lineHeight: 1.35,
        fontFamily: '"Cascadia Code", "Fira Code", "JetBrains Mono", Menlo, Consolas, monospace',
        scrollback: 5000,
        convertEol: false,
        theme: currentThemeMode === "light" ? LIGHT_THEME : DARK_THEME,
      });

      if (global.FitAddon && global.FitAddon.FitAddon) {
        fitAddon = new global.FitAddon.FitAddon();
        term.loadAddon(fitAddon);
      }

      term.open(containerEl);

      term.attachCustomKeyEventHandler(function (ev) {
        if (ev.type !== "keydown") return true;
        var ctrlOrMeta = ev.ctrlKey || ev.metaKey;
        // Ctrl+Shift+C or Ctrl+C with active selection -> copy instead of SIGINT
        if (ctrlOrMeta && ev.key && ev.key.toLowerCase() === "c") {
          if (ev.shiftKey || term.hasSelection()) {
            var sel = term.getSelection();
            if (sel && navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(sel).catch(function () {});
            }
            return false;
          }
        }
        // Ctrl+Shift+V -> let browser paste
        if (ctrlOrMeta && ev.shiftKey && ev.key && ev.key.toLowerCase() === "v") {
          return false;
        }
        return true;
      });

      term.onData(function (data) {
        if (!session || !session.interactive) return;
        sendInput(data);
      });

      containerEl.addEventListener("mousedown", function () {
        if (term && session && session.interactive) {
          term.focus();
        }
      });

      if (global.ResizeObserver) {
        resizeObserver = new global.ResizeObserver(function () {
          scheduleFit();
        });
        resizeObserver.observe(containerEl);
      }
      global.addEventListener("resize", scheduleFit);

      scheduleFit();
      return term;
    }

    function scheduleFit() {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(function () {
        fitNow();
      }, 40);
    }

    function fitNow() {
      if (!term || !fitAddon || !containerEl) return;
      if (containerEl.offsetWidth < 20 || containerEl.offsetHeight < 20) return;
      try {
        fitAddon.fit();
      } catch (e) {
        return;
      }
      scheduleResizeNotify();
    }

    function getSize() {
      if (term && term.cols && term.rows) {
        return { cols: term.cols, rows: term.rows };
      }
      return { cols: 80, rows: 24 };
    }

    function scheduleResizeNotify() {
      if (!session || !session.interactive) return;
      clearTimeout(resizeSendTimer);
      resizeSendTimer = setTimeout(function () {
        sendResize(false);
      }, 60);
    }

    function sendResize(force) {
      if (!session || !session.interactive) return;
      var sz = getSize();
      if (!force && sz.cols === lastSentSize.cols && sz.rows === lastSentSize.rows) {
        return;
      }
      lastSentSize = { cols: sz.cols, rows: sz.rows };

      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "resize", cols: sz.cols, rows: sz.rows }));
          return;
        } catch (e) { /* fall through */ }
      }

      var endpoint =
        session.kind === "terminal"
          ? "/terminals/" + session.id + "/resize"
          : "/task/" + session.id + "/resize";
      apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cols: sz.cols, rows: sz.rows }),
      }).catch(function () {});
    }

    function sendInput(data) {
      if (!session || !session.interactive || !data) return;

      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "input", data: data }));
          return;
        } catch (e) { /* fall through to HTTP */ }
      }

      inputBuffer += data;
      flushHttpInput();
    }

    function flushHttpInput() {
      if (inputSending || !inputBuffer || !session || !session.interactive) return;
      var activeSession = session;
      var chunk = inputBuffer;
      inputBuffer = "";
      inputSending = true;

      var endpoint =
        activeSession.kind === "terminal"
          ? "/terminals/" + activeSession.id + "/input"
          : "/task/" + activeSession.id + "/input";

      apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: chunk }),
      })
        .then(function () {
          // Trigger rapid echo fetch when on HTTP fallback
          if (session === activeSession && httpPollTimer) {
            setTimeout(function () {
              if (session === activeSession) pollHttpOnce();
            }, 25);
          }
        })
        .catch(function () {})
        .finally(function () {
          inputSending = false;
          if (inputBuffer && session === activeSession && session.interactive) {
            flushHttpInput();
          }
        });
    }

    function cleanupTransport() {
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (httpPollTimer) {
        clearInterval(httpPollTimer);
        httpPollTimer = null;
      }
      httpInFlight = false;
      inputBuffer = "";
      inputSending = false;

      if (ws) {
        var oldWs = ws;
        ws = null;
        try {
          oldWs.onopen = null;
          oldWs.onmessage = null;
          oldWs.onerror = null;
          oldWs.onclose = null;
          if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
            oldWs.close();
          }
        } catch (e) { /* ignore */ }
      }
      wsOpened = false;
    }

    function updateCursorForInteractive(interactive) {
      if (!term) return;
      try {
        term.options.cursorBlink = !!interactive;
        term.options.cursorStyle = interactive ? "block" : "underline";
      } catch (e) { /* ignore */ }
    }

    function startHttpPolling(activeSession) {
      if (session !== activeSession || activeSession.finished) return;
      if (httpPollTimer) return;
      pollHttpOnce();
      httpPollTimer = setInterval(function () {
        if (session !== activeSession || activeSession.finished) {
          clearInterval(httpPollTimer);
          httpPollTimer = null;
          return;
        }
        pollHttpOnce();
      }, 220);
    }

    function pollHttpOnce() {
      if (!session || session.finished || httpInFlight) return;
      var activeSession = session;
      httpInFlight = true;

      var url =
        activeSession.kind === "terminal"
          ? "/terminals/" + activeSession.id + "?offset=" + activeSession.offset
          : "/task/" + activeSession.id + "?offset=" + activeSession.offset;

      apiJson(url)
        .then(function (data) {
          if (session !== activeSession) return;

          if (data.output) {
            write(data.output);
          }
          if (activeSession.kind === "terminal" && data.log_size != null) {
            activeSession.offset = data.log_size;
          } else if (activeSession.kind === "task" && data.output_len != null) {
            activeSession.offset = data.output_len;
          }

          if (activeSession.onMeta) activeSession.onMeta(data);

          var isRunning = data.status === "running" || data.status === "pending";
          var wasInteractive = activeSession.interactive;
          activeSession.interactive = isRunning && !!data.interactive;
          updateCursorForInteractive(activeSession.interactive);

          if (!wasInteractive && activeSession.interactive) {
            sendResize(true);
          }

          if (activeSession.onStatus) {
            activeSession.onStatus({
              status: data.status,
              exit_code: data.exit_code,
              interactive: activeSession.interactive,
              data: data,
            });
          }

          if (!isRunning) {
            activeSession.finished = true;
            if (httpPollTimer) {
              clearInterval(httpPollTimer);
              httpPollTimer = null;
            }
          }
        })
        .catch(function () {
          if (session === activeSession && httpPollTimer) {
            clearInterval(httpPollTimer);
            httpPollTimer = null;
          }
        })
        .finally(function () {
          httpInFlight = false;
        });
    }

    function connectWebSocket(activeSession) {
      if (!global.WebSocket) {
        startHttpPolling(activeSession);
        return;
      }

      var url = buildWsUrl(activeSession.kind, activeSession.id, activeSession.offset);
      wsOpened = false;

      try {
        ws = new WebSocket(url);
      } catch (e) {
        ws = null;
        startHttpPolling(activeSession);
        return;
      }

      var connectTimeout = setTimeout(function () {
        if (!wsOpened && session === activeSession) {
          try { if (ws) ws.close(); } catch (e) {}
          ws = null;
          startHttpPolling(activeSession);
        }
      }, 2500);

      ws.onopen = function () {
        clearTimeout(connectTimeout);
        if (session !== activeSession) {
          try { ws.close(); } catch (e) {}
          return;
        }
        wsOpened = true;
        sendResize(true);
        wsPingTimer = setInterval(function () {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: "ping" })); } catch (e) {}
          }
        }, 25000);
      };

      ws.onmessage = function (ev) {
        if (session !== activeSession) return;
        var msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (e) {
          return;
        }
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "output" && msg.data) {
          write(msg.data);
          if (typeof msg.offset === "number") {
            activeSession.offset = msg.offset;
          }
        } else if (msg.type === "status") {
          var isRunning = msg.status === "running" || msg.status === "pending";
          var wasInteractive = activeSession.interactive;
          activeSession.interactive = isRunning && !!msg.interactive;
          updateCursorForInteractive(activeSession.interactive);

          if (!wasInteractive && activeSession.interactive) {
            sendResize(true);
          }

          if (activeSession.onStatus) {
            activeSession.onStatus({
              status: msg.status,
              exit_code: msg.exit_code,
              interactive: activeSession.interactive,
              data: msg,
            });
          }

          if (!isRunning) {
            activeSession.finished = true;
            if (wsPingTimer) {
              clearInterval(wsPingTimer);
              wsPingTimer = null;
            }
          }
        }
      };

      ws.onerror = function () {
        clearTimeout(connectTimeout);
        if (session === activeSession && !activeSession.finished) {
          if (ws) {
            try { ws.close(); } catch (e) {}
            ws = null;
          }
          startHttpPolling(activeSession);
        }
      };

      ws.onclose = function () {
        clearTimeout(connectTimeout);
        if (wsPingTimer) {
          clearInterval(wsPingTimer);
          wsPingTimer = null;
        }
        ws = null;
        if (session === activeSession && !activeSession.finished) {
          startHttpPolling(activeSession);
        }
      };
    }

    function attach(opts) {
      ensureTerminal();
      cleanupTransport();
      lastSentSize = { cols: 0, rows: 0 };

      session = {
        kind: opts.kind,
        id: opts.id,
        offset: opts.offset || 0,
        interactive: !!opts.interactive,
        finished: false,
        onStatus: opts.onStatus || null,
        onMeta: opts.onMeta || null,
      };
      updateCursorForInteractive(session.interactive);
      fitNow();
      connectWebSocket(session);
    }

    function detach() {
      cleanupTransport();
      session = null;
      updateCursorForInteractive(false);
    }

    function reset() {
      ensureTerminal();
      if (term) {
        term.reset();
      }
    }

    function clear() {
      ensureTerminal();
      if (term) {
        term.clear();
      }
    }

    function write(text) {
      ensureTerminal();
      if (term && text) {
        term.write(text);
      }
    }

    function writeLine(text, colorCode) {
      ensureTerminal();
      if (!term) return;
      var line = colorCode ? "\x1b[" + colorCode + "m" + text + "\x1b[0m\r\n" : text + "\r\n";
      term.write(line);
    }

    function focus() {
      if (term) {
        try { term.focus(); } catch (e) {}
      }
    }

    function setTheme(themeMode) {
      currentThemeMode = themeMode === "light" ? "light" : "dark";
      if (term) {
        term.options.theme = currentThemeMode === "light" ? LIGHT_THEME : DARK_THEME;
      }
    }

    function isInteractive() {
      return !!(session && session.interactive);
    }

    ensureTerminal();

    return {
      attach: attach,
      detach: detach,
      reset: reset,
      clear: clear,
      write: write,
      writeLine: writeLine,
      sendInput: sendInput,
      focus: focus,
      fit: fitNow,
      scheduleFit: scheduleFit,
      getSize: getSize,
      setTheme: setTheme,
      isInteractive: isInteractive,
    };
  }

  global.pyrunnerTerminal = {
    createController: createController,
  };
})(window);
