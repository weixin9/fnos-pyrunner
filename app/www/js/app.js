(function () {
  "use strict";

  const apiFetch = window.pyrunnerCommon
    ? window.pyrunnerCommon.apiFetch.bind(window.pyrunnerCommon)
    : function (path, options) { return fetch("./api/" + path.replace(/^\//, ""), options); };

  function api(path, options) {
    const url = path.startsWith("/") ? path : "/" + path;
    return apiFetch(url, options).then(function (r) {
      return r.ok ? r.json() : r.json().then(function (e) {
        return Promise.reject(new Error(e.error || "HTTP " + r.status));
      });
    });
  }

  const TERMINAL_STATUS_LABEL = {
    running: "●",
    done: "✓",
    killed: "■",
    error: "✗",
    interrupted: "!",
    pending: "…",
  };

  const FINISHED_STATUS_MAP = {
    done: ["done", "完成"],
    error: ["error", "错误"],
    timeout: ["error", "超时"],
    killed: ["error", "已终止"],
    interrupted: ["error", "已中断"],
  };

  let editor = null;
  let termCtrl = null;
  let currentPath = "";
  let savedContent = "";
  let isDirty = false;
  let currentTaskId = null;
  let foregroundRunning = false;
  let foregroundHeaderLines = [];
  let outputExpandedHeight = 240;

  let displayMode = "idle"; // "idle" | "foreground" | "terminal"
  let currentTerminalId = null;
  let terminalList = [];
  let terminalListTimer = null;
  let terminalSelectLocked = false;
  let terminalSelectPendingSync = false;

  const els = {
    filePath: document.getElementById("filePath"),
    unsavedDot: document.getElementById("unsavedDot"),
    btnTheme: document.getElementById("btnTheme"),
    themeIcon: document.getElementById("themeIcon"),
    themePrefSelect: document.getElementById("themePrefSelect"),
    btnSave: document.getElementById("btnSave"),
    btnRun: document.getElementById("btnRun"),
    btnRunBackground: document.getElementById("btnRunBackground"),
    btnStop: document.getElementById("btnStop"),
    argsInput: document.getElementById("argsInput"),
    outputArea: document.getElementById("outputArea"),
    touchKeys: document.getElementById("touchKeys"),
    statusDot: document.getElementById("statusDot"),
    statusText: document.getElementById("statusText"),
    exitCodeDisplay: document.getElementById("exitCodeDisplay"),
    exitCodeValue: document.getElementById("exitCodeValue"),
    editorPanel: document.getElementById("editorPanel"),
    emptyState: document.getElementById("emptyState"),
    outputPanel: document.getElementById("outputPanel"),
    resizeHandle: document.getElementById("resizeHandle"),
    btnToggleOutput: document.getElementById("btnToggleOutput"),
    mainArea: document.getElementById("mainArea"),
    toast: document.getElementById("toast"),
    terminalSelect: document.getElementById("terminalSelect"),
    btnNewShell: document.getElementById("btnNewShell"),
    btnClearOutput: document.getElementById("btnClearOutput"),
    btnDeleteTerminal: document.getElementById("btnDeleteTerminal"),
  };

  function getResolvedTheme() {
    if (window.pyrunnerTheme) return window.pyrunnerTheme.getResolved();
    return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  }

  function syncThemeUI(resolved, pref) {
    var mode = resolved || getResolvedTheme();
    var p = pref || (window.pyrunnerTheme ? window.pyrunnerTheme.getPref() : "auto");

    if (els.themeIcon) {
      els.themeIcon.textContent = mode === "dark" ? "☀" : "🌙";
    }
    if (els.btnTheme) {
      var modeLabel = mode === "dark" ? "深色" : "浅色";
      var prefLabel = p === "auto" ? "跟随系统·" + modeLabel : modeLabel;
      els.btnTheme.title =
        (mode === "dark" ? "切换到浅色模式" : "切换到深色模式") +
        "（当前：" + prefLabel + "；Shift+点击跟随系统）";
      els.btnTheme.setAttribute("aria-label", mode === "dark" ? "切换到浅色模式" : "切换到深色模式");
    }
    if (els.themePrefSelect && els.themePrefSelect.value !== p) {
      els.themePrefSelect.value = p;
    }
    if (editor) {
      editor.setOption("theme", mode === "dark" ? "material-darker" : "eclipse");
    }
    if (termCtrl) {
      termCtrl.setTheme(mode);
    }
  }

  function showToast(msg, type) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.className = "toast show" + (type ? " " + type : "");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { els.toast.className = "toast"; }, 2500);
  }
  window.pyrunnerShowToast = showToast;

  function setDirty(dirty) {
    isDirty = dirty;
    if (els.unsavedDot) els.unsavedDot.classList.toggle("visible", dirty);
    const name = currentPath ? currentPath.split("/").pop() : "Python 编辑器";
    document.title = (dirty ? "● " : "") + name + " - pyrunner";
  }

  function initEditor() {
    if (editor || !els.editorPanel) return;
    var isMobile = /Android|iPhone|iPad|iPod|Mobile|webOS/i.test(navigator.userAgent);
    editor = CodeMirror(els.editorPanel, {
      value: "",
      mode: "python",
      theme: getResolvedTheme() === "dark" ? "material-darker" : "eclipse",
      lineNumbers: true,
      indentUnit: 4,
      tabSize: 4,
      indentWithTabs: false,
      lineWrapping: false,
      inputStyle: "textarea",
      autofocus: !isMobile,
      extraKeys: {
        Tab: function (cm) {
          if (cm.somethingSelected()) cm.indentSelection("add");
          else cm.replaceSelection("    ", "end");
        },
        "Ctrl-S": function () { saveFile(); },
        "Cmd-S": function () { saveFile(); },
        "F5": function () { runScript(); },
      },
    });
    editor.on("change", function () {
      setDirty(editor.getValue() !== savedContent);
    });
    syncThemeUI();
    setTimeout(function () { editor.refresh(); }, 0);
  }

  function initTerminal() {
    if (termCtrl || !els.outputArea || !window.pyrunnerTerminal) return;
    termCtrl = window.pyrunnerTerminal.createController(els.outputArea);
    termCtrl.setTheme(getResolvedTheme());
  }

  function setCurrentPath(path) {
    if (!path || path === currentPath) return;
    currentPath = path;
    loadFile();
  }

  function loadFile() {
    if (!currentPath) {
      if (els.emptyState) els.emptyState.style.display = "flex";
      if (els.filePath) els.filePath.textContent = "未打开文件";
      if (window.pyrunnerEnv) window.pyrunnerEnv.setScriptPath("");
      return;
    }

    if (els.emptyState) els.emptyState.style.display = "none";
    if (els.filePath) {
      els.filePath.textContent = currentPath;
      els.filePath.title = currentPath;
    }
    if (window.pyrunnerEnv) window.pyrunnerEnv.setScriptPath(currentPath);

    api("/file?path=" + encodeURIComponent(currentPath))
      .then(function (data) {
        savedContent = data.content;
        if (!editor) initEditor();
        editor.setValue(data.content);
        editor.clearHistory();
        setDirty(false);
        setTimeout(function () { editor.refresh(); }, 0);
      })
      .catch(function (err) {
        showToast("加载失败: " + err.message, "error");
        if (!editor) initEditor();
      });
  }

  function saveFile() {
    if (!currentPath) {
      showToast("未打开文件，无法保存", "error");
      return;
    }
    if (!editor) return;

    const content = editor.getValue();
    if (els.btnSave) els.btnSave.disabled = true;

    api("/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: currentPath, content: content }),
    })
      .then(function () {
        savedContent = content;
        setDirty(false);
        showToast("已保存", "success");
      })
      .catch(function (err) { showToast("保存失败: " + err.message, "error"); })
      .finally(function () { if (els.btnSave) els.btnSave.disabled = false; });
  }

  function saveBeforeRun() {
    if (!isDirty || !editor) return Promise.resolve();
    const content = editor.getValue();
    return api("/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: currentPath, content: content }),
    }).then(function () {
      savedContent = content;
      setDirty(false);
    });
  }

  function isOutputCollapsed() {
    return els.mainArea && els.mainArea.classList.contains("output-collapsed");
  }

  function updateToggleOutputBtn(expanded) {
    if (!els.btnToggleOutput) return;
    const icon = els.btnToggleOutput.querySelector(".output-toggle-icon");
    if (icon) icon.textContent = expanded ? "▼" : "▲";
    els.btnToggleOutput.title = expanded ? "收起终端" : "展开终端";
    els.btnToggleOutput.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function expandOutputPanel() {
    if (!els.outputPanel || !els.mainArea) return;
    els.mainArea.classList.remove("output-collapsed");
    if (outputExpandedHeight) {
      els.outputPanel.style.height = outputExpandedHeight + "px";
    }
    updateToggleOutputBtn(true);
    if (termCtrl) termCtrl.scheduleFit();
    if (editor) setTimeout(function () { editor.refresh(); }, 50);
  }

  function collapseOutputPanel() {
    if (!els.outputPanel || !els.mainArea) return;
    if (!isOutputCollapsed()) {
      outputExpandedHeight = els.outputPanel.offsetHeight || outputExpandedHeight;
    }
    els.mainArea.classList.add("output-collapsed");
    els.outputPanel.style.height = "";
    updateToggleOutputBtn(false);
    if (editor) setTimeout(function () { editor.refresh(); }, 50);
  }

  function toggleOutputPanel() {
    if (isOutputCollapsed()) expandOutputPanel();
    else collapseOutputPanel();
  }

  function setTouchKeysVisible(visible) {
    if (!els.touchKeys) return;
    els.touchKeys.hidden = !visible;
    if (termCtrl) termCtrl.scheduleFit();
  }

  function setStatus(status, text) {
    if (els.statusDot) els.statusDot.className = "status-dot " + status;
    if (els.statusText) els.statusText.textContent = text;
  }

  function getTerminalMeta(terminalId) {
    return terminalList.find(function (t) { return t.id === terminalId; });
  }

  function isViewedTerminalRunning() {
    if (displayMode !== "terminal" || !currentTerminalId) return false;
    const meta = getTerminalMeta(currentTerminalId);
    return !!(meta && (meta.status === "running" || meta.status === "pending"));
  }

  function updateStopButton() {
    if (!els.btnStop) return;
    const fgActive = displayMode === "foreground" && foregroundRunning;
    els.btnStop.disabled = !(fgActive || isViewedTerminalRunning() || foregroundRunning);
  }

  function setForegroundRunning(running) {
    foregroundRunning = !!running;
    if (els.btnRun) els.btnRun.disabled = running;
    if (els.argsInput) els.argsInput.disabled = running;
    if (editor) editor.setOption("readOnly", running);
    updateStopButton();
  }

  function terminalOptionLabel(t) {
    const icon = TERMINAL_STATUS_LABEL[t.status] || "?";
    const kindTag = t.kind === "shell" ? "⌘ " : "";
    const suffix = t.status === "running" ? " (运行中)" : "";
    return icon + " " + kindTag + (t.title || t.script_path || t.id) + suffix;
  }

  function requestTerminalSelectSync(selectId) {
    if (terminalSelectLocked) {
      terminalSelectPendingSync = true;
      return;
    }
    renderTerminalSelect(selectId);
  }

  function unlockTerminalSelect() {
    terminalSelectLocked = false;
    if (terminalSelectPendingSync) {
      terminalSelectPendingSync = false;
      renderTerminalSelect(displayMode === "terminal" ? currentTerminalId : undefined);
    }
  }

  function renderTerminalSelect(selectId) {
    if (!els.terminalSelect) return;
    const sel = els.terminalSelect;
    const prev = selectId !== undefined ? selectId : sel.value;

    let defaultOpt = sel.querySelector('option[value=""]');
    if (!defaultOpt) {
      defaultOpt = document.createElement("option");
      defaultOpt.value = "";
      defaultOpt.textContent = "前台运行";
      sel.insertBefore(defaultOpt, sel.firstChild);
    }

    const seen = new Set([""]);
    terminalList.forEach(function (t) {
      seen.add(t.id);
      let opt = Array.from(sel.options).find(function (o) { return o.value === t.id; });
      const label = terminalOptionLabel(t);
      if (!opt) {
        opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = label;
        sel.appendChild(opt);
      } else if (opt.textContent !== label) {
        opt.textContent = label;
      }
    });

    Array.from(sel.options).forEach(function (opt) {
      if (opt.value && !seen.has(opt.value)) opt.remove();
    });

    if (prev && Array.from(sel.options).some(function (o) { return o.value === prev; })) {
      if (sel.value !== prev) sel.value = prev;
    } else if (prev === "") {
      sel.value = "";
    }
  }

  function setupTerminalSelectInteraction() {
    const sel = els.terminalSelect;
    if (!sel) return;

    function lockSelect() {
      terminalSelectLocked = true;
    }

    sel.addEventListener("pointerdown", lockSelect);
    sel.addEventListener("mousedown", lockSelect);
    sel.addEventListener("focus", lockSelect);
    sel.addEventListener("keydown", function (e) {
      if (e.key === " " || e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
        lockSelect();
      }
    });
    sel.addEventListener("keyup", function (e) {
      if (e.key === "Escape") setTimeout(unlockTerminalSelect, 0);
    });
    sel.addEventListener("blur", function () {
      setTimeout(unlockTerminalSelect, 0);
    });
    sel.addEventListener("change", function () {
      terminalSelectLocked = false;
      terminalSelectPendingSync = false;
      onTerminalSelectChange();
      setTimeout(function () {
        renderTerminalSelect(displayMode === "terminal" ? currentTerminalId : undefined);
      }, 0);
    });
  }

  function updateDeleteButton() {
    if (!els.btnDeleteTerminal) return;
    const meta = currentTerminalId ? getTerminalMeta(currentTerminalId) : null;
    const canDelete = displayMode === "terminal" && meta && meta.status !== "running";
    els.btnDeleteTerminal.hidden = !canDelete;
  }

  function refreshTerminalList(selectId) {
    return api("/terminals").then(function (data) {
      terminalList = data.terminals || [];
      requestTerminalSelectSync(selectId);
      updateDeleteButton();
      updateStopButton();
    }).catch(function () { /* ignore */ });
  }

  function applyFinishedStatus(data) {
    const code = data.exit_code;
    if (els.exitCodeDisplay) {
      els.exitCodeDisplay.style.display = code != null ? "" : "none";
    }
    if (els.exitCodeValue && code != null) {
      els.exitCodeValue.textContent = code;
      els.exitCodeValue.className = "exit-code " + (code === 0 ? "success" : "fail");
    }
    const mapped = FINISHED_STATUS_MAP[data.status] || ["done", data.status || "完成"];
    setStatus(mapped[0], mapped[1]);
  }

  function handleForegroundStatus(ev) {
    if (displayMode !== "foreground") return;
    const isRunning = ev.status === "running" || ev.status === "pending";
    if (isRunning) {
      setStatus("running", "运行中（交互式）");
      if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";
      setForegroundRunning(true);
      setTouchKeysVisible(!!ev.interactive);
      return;
    }

    setForegroundRunning(false);
    setTouchKeysVisible(false);
    applyFinishedStatus(ev);
    updateStopButton();
  }

  function switchToForegroundView() {
    initTerminal();
    if (termCtrl) termCtrl.detach();

    displayMode = currentTaskId ? "foreground" : "idle";
    currentTerminalId = null;
    try { sessionStorage.removeItem("pyrunner_last_terminal"); } catch (e) { /* ignore */ }
    if (els.terminalSelect) els.terminalSelect.value = "";

    if (termCtrl) termCtrl.reset();

    if (currentTaskId) {
      foregroundHeaderLines.forEach(function (line) {
        termCtrl.writeLine(line, "32");
      });
      termCtrl.attach({
        kind: "task",
        id: currentTaskId,
        offset: 0,
        interactive: foregroundRunning,
        onStatus: handleForegroundStatus,
      });
      if (foregroundRunning) {
        setStatus("running", "运行中（交互式）");
        setTouchKeysVisible(true);
      }
    } else {
      setStatus("idle", "就绪");
      if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";
      setTouchKeysVisible(false);
    }
    updateDeleteButton();
    updateStopButton();
  }

  function handleTerminalStatus(terminalId, ev) {
    const idx = terminalList.findIndex(function (t) { return t.id === terminalId; });
    if (idx >= 0) {
      terminalList[idx] = Object.assign({}, terminalList[idx], {
        status: ev.status,
        exit_code: ev.exit_code,
        interactive: ev.interactive,
      });
    }

    if (displayMode !== "terminal" || currentTerminalId !== terminalId) return;

    const isRunning = ev.status === "running" || ev.status === "pending";
    if (isRunning) {
      setStatus("running", ev.interactive ? "运行中（交互式）" : "运行中...");
      if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";
      setTouchKeysVisible(!!ev.interactive);
      updateDeleteButton();
      updateStopButton();
      return;
    }

    setTouchKeysVisible(false);
    applyFinishedStatus(ev);
    requestTerminalSelectSync(terminalId);
    updateDeleteButton();
    updateStopButton();
  }

  function switchToTerminalView(terminalId, autoFocus) {
    if (!terminalId) {
      switchToForegroundView();
      return;
    }

    initTerminal();
    if (termCtrl) termCtrl.detach();

    displayMode = "terminal";
    currentTerminalId = terminalId;
    try { sessionStorage.setItem("pyrunner_last_terminal", terminalId); } catch (e) { /* ignore */ }
    if (els.terminalSelect) els.terminalSelect.value = terminalId;

    if (termCtrl) termCtrl.reset();
    expandOutputPanel();

    const meta = getTerminalMeta(terminalId);
    const initiallyRunning = !!(meta && (meta.status === "running" || meta.status === "pending"));
    if (initiallyRunning) {
      setStatus("running", "连接中...");
      if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";
    }

    termCtrl.attach({
      kind: "terminal",
      id: terminalId,
      offset: 0,
      interactive: initiallyRunning,
      onStatus: function (ev) {
        handleTerminalStatus(terminalId, ev);
      },
      onMeta: function (data) {
        const idx = terminalList.findIndex(function (t) { return t.id === terminalId; });
        if (idx >= 0) {
          terminalList[idx] = Object.assign({}, terminalList[idx], {
            status: data.status,
            exit_code: data.exit_code,
            log_size: data.log_size,
            interactive: data.interactive,
          });
        } else {
          terminalList.push(data);
        }
      },
    });

    if (autoFocus && termCtrl) {
      setTimeout(function () { termCtrl.focus(); }, 60);
    }

    updateDeleteButton();
    updateStopButton();
  }

  function runScript() {
    if (!currentPath) {
      showToast("未打开文件，无法运行", "error");
      return;
    }

    initTerminal();
    saveBeforeRun()
      .then(function () {
        expandOutputPanel();
        if (termCtrl) termCtrl.detach();
        currentTerminalId = null;
        displayMode = "foreground";
        if (els.terminalSelect) els.terminalSelect.value = "";
        try { sessionStorage.removeItem("pyrunner_last_terminal"); } catch (e) {}

        if (termCtrl) {
          termCtrl.reset();
          termCtrl.fit();
        }

        const args = els.argsInput ? els.argsInput.value : "";
        const runtime = window.pyrunnerEnv ? window.pyrunnerEnv.getRuntime() : {};
        const py = runtime.python_path || "python3";

        foregroundHeaderLines = ["$ " + py + " " + currentPath + (args ? " " + args : "")];
        if (runtime.mode === "venv" && runtime.venv_path) {
          foregroundHeaderLines.push("# venv: " + runtime.venv_path);
        }
        foregroundHeaderLines.forEach(function (line) {
          termCtrl.writeLine(line, "32");
        });

        setStatus("running", "运行中（交互式）");
        setForegroundRunning(true);
        setTouchKeysVisible(true);
        if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";

        const sz = termCtrl ? termCtrl.getSize() : { cols: 80, rows: 24 };
        const url =
          "/execute?path=" + encodeURIComponent(currentPath) +
          "&args=" + encodeURIComponent(args) +
          "&cols=" + encodeURIComponent(sz.cols) +
          "&rows=" + encodeURIComponent(sz.rows);

        return api(url);
      })
      .then(function (data) {
        if (!data) return;
        currentTaskId = data.task_id;
        displayMode = "foreground";
        termCtrl.attach({
          kind: "task",
          id: currentTaskId,
          offset: 0,
          interactive: true,
          onStatus: handleForegroundStatus,
        });
        setTimeout(function () { if (termCtrl) termCtrl.focus(); }, 50);
        updateDeleteButton();
        updateStopButton();
      })
      .catch(function (err) {
        if (termCtrl) termCtrl.writeLine("启动失败: " + err.message, "31");
        setStatus("error", "失败");
        setForegroundRunning(false);
        setTouchKeysVisible(false);
        currentTaskId = null;
      });
  }

  function runScriptBackground() {
    if (!currentPath) {
      showToast("未打开文件，无法运行", "error");
      return;
    }

    initTerminal();
    saveBeforeRun()
      .then(function () {
        const args = els.argsInput ? els.argsInput.value : "";
        const sz = termCtrl ? termCtrl.getSize() : { cols: 80, rows: 24 };
        return api("/terminals/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            script_path: currentPath,
            args: args,
            cols: sz.cols,
            rows: sz.rows,
          }),
        });
      })
      .then(function (term) {
        if (!term) return;
        showToast("已在后台启动: " + (term.title || term.id), "success");
        return refreshTerminalList(term.id).then(function () {
          switchToTerminalView(term.id, true);
        });
      })
      .catch(function (err) {
        showToast("后台启动失败: " + err.message, "error");
      });
  }

  function openNewShell() {
    initTerminal();
    expandOutputPanel();
    if (termCtrl) termCtrl.fit();
    const sz = termCtrl ? termCtrl.getSize() : { cols: 80, rows: 24 };

    if (els.btnNewShell) els.btnNewShell.disabled = true;
    api("/terminals/shell", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        script_path: currentPath || "",
        cols: sz.cols,
        rows: sz.rows,
      }),
    })
      .then(function (term) {
        if (!term) return;
        showToast("已打开交互式终端: " + (term.title || term.id), "success");
        return refreshTerminalList(term.id).then(function () {
          switchToTerminalView(term.id, true);
        });
      })
      .catch(function (err) {
        showToast("创建终端失败: " + err.message, "error");
      })
      .finally(function () {
        if (els.btnNewShell) els.btnNewShell.disabled = false;
      });
  }

  function stopScript() {
    if (displayMode === "terminal" && currentTerminalId && isViewedTerminalRunning()) {
      api("/terminals/" + currentTerminalId + "/stop", { method: "POST" })
        .then(function (meta) {
          handleTerminalStatus(currentTerminalId, {
            status: meta.status || "killed",
            exit_code: meta.exit_code != null ? meta.exit_code : -9,
            interactive: false,
          });
          refreshTerminalList(currentTerminalId);
        })
        .catch(function (err) {
          showToast("停止失败: " + err.message, "error");
        });
      return;
    }
    if (!currentTaskId || !foregroundRunning) return;
    api("/task/" + currentTaskId + "/stop", { method: "POST" })
      .then(function (data) {
        if (displayMode === "foreground") {
          handleForegroundStatus({
            status: data.status || "killed",
            exit_code: data.exit_code != null ? data.exit_code : -9,
            interactive: false,
          });
        } else {
          setForegroundRunning(false);
        }
      })
      .catch(function () { /* ignore */ });
  }

  function deleteCurrentTerminal() {
    if (!currentTerminalId) return;
    const id = currentTerminalId;
    api("/terminals/" + id, { method: "DELETE" })
      .then(function () {
        showToast("终端已删除", "success");
        if (termCtrl) {
          termCtrl.detach();
          termCtrl.reset();
        }
        currentTerminalId = null;
        displayMode = "idle";
        setStatus("idle", "就绪");
        if (els.exitCodeDisplay) els.exitCodeDisplay.style.display = "none";
        setTouchKeysVisible(false);
        try { sessionStorage.removeItem("pyrunner_last_terminal"); } catch (e) { /* ignore */ }
        return refreshTerminalList("");
      })
      .catch(function (err) {
        showToast("删除失败: " + err.message, "error");
      });
  }

  function onTerminalSelectChange() {
    const val = els.terminalSelect ? els.terminalSelect.value : "";
    if (!val) switchToForegroundView();
    else switchToTerminalView(val, true);
  }

  function restoreTerminalView() {
    let last = "";
    try { last = sessionStorage.getItem("pyrunner_last_terminal") || ""; } catch (e) { /* ignore */ }
    if (last && terminalList.some(function (t) { return t.id === last; })) {
      switchToTerminalView(last, false);
      return;
    }
    const running = terminalList.find(function (t) { return t.status === "running"; });
    if (running) {
      switchToTerminalView(running.id, false);
    }
  }

  function setupResize() {
    if (!els.resizeHandle || !els.outputPanel) return;
    els.resizeHandle.addEventListener("mousedown", function (e) {
      if (isOutputCollapsed()) return;
      e.preventDefault();
      const startY = e.clientY;
      const startH = els.outputPanel.offsetHeight;
      function onMove(ev) {
        const delta = startY - ev.clientY;
        const newH = Math.max(100, Math.min(window.innerHeight * 0.72, startH + delta));
        els.outputPanel.style.height = newH + "px";
        outputExpandedHeight = newH;
        if (termCtrl) termCtrl.scheduleFit();
      }
      function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        if (termCtrl) termCtrl.fit();
        if (editor) editor.refresh();
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  }

  function setupTouchKeys() {
    if (!els.touchKeys) return;
    els.touchKeys.addEventListener("click", function (e) {
      const btn = e.target.closest(".touch-key");
      if (!btn || !termCtrl) return;
      const seq = btn.getAttribute("data-seq");
      if (seq) {
        termCtrl.sendInput(seq);
        termCtrl.focus();
      }
    });
  }

  function setupThemeControls() {
    if (window.pyrunnerTheme) {
      window.pyrunnerTheme.onChange(function (resolved, pref) {
        syncThemeUI(resolved, pref);
      });
      syncThemeUI(window.pyrunnerTheme.getResolved(), window.pyrunnerTheme.getPref());
    }

    if (els.btnTheme) {
      els.btnTheme.addEventListener("click", function (e) {
        if (!window.pyrunnerTheme) return;
        if (e.shiftKey) {
          const resolved = window.pyrunnerTheme.setPref("auto");
          showToast("主题已跟随系统（当前：" + (resolved === "dark" ? "深色" : "浅色") + "）", "success");
        } else {
          const next = window.pyrunnerTheme.toggle();
          showToast("已切换至" + (next === "dark" ? "深色" : "浅色") + "模式", "success");
        }
      });
    }

    if (els.themePrefSelect) {
      els.themePrefSelect.addEventListener("change", function () {
        if (!window.pyrunnerTheme) return;
        const pref = els.themePrefSelect.value;
        const resolved = window.pyrunnerTheme.setPref(pref);
        const label = pref === "auto"
          ? "跟随系统（" + (resolved === "dark" ? "深色" : "浅色") + "）"
          : (pref === "dark" ? "深色模式" : "浅色模式");
        showToast("外观主题：" + label, "success");
      });
    }
  }

  window.pyrunnerOnPanelRestore = function () {
    if (editor) setTimeout(function () { editor.refresh(); }, 0);
    if (termCtrl) termCtrl.scheduleFit();
  };

  function initApp() {
    initTerminal();
    setupThemeControls();

    if (els.btnSave) els.btnSave.addEventListener("click", saveFile);
    if (els.btnRun) els.btnRun.addEventListener("click", runScript);
    if (els.btnRunBackground) els.btnRunBackground.addEventListener("click", runScriptBackground);
    if (els.btnStop) els.btnStop.addEventListener("click", stopScript);
    if (els.btnToggleOutput) els.btnToggleOutput.addEventListener("click", toggleOutputPanel);
    if (els.btnNewShell) els.btnNewShell.addEventListener("click", openNewShell);
    if (els.btnClearOutput) {
      els.btnClearOutput.addEventListener("click", function () {
        if (termCtrl) {
          termCtrl.clear();
          if (termCtrl.isInteractive()) termCtrl.focus();
        }
      });
    }
    setupTerminalSelectInteraction();
    setupTouchKeys();
    if (els.btnDeleteTerminal) els.btnDeleteTerminal.addEventListener("click", deleteCurrentTerminal);
    setupResize();

    refreshTerminalList().then(restoreTerminalView);
    terminalListTimer = setInterval(function () {
      refreshTerminalList(displayMode === "terminal" ? currentTerminalId : undefined);
    }, 8000);

    if (window.pyrunnerCommon) {
      window.pyrunnerCommon.watchFilePath(setCurrentPath);
    } else {
      const params = new URLSearchParams(window.location.search);
      setCurrentPath(params.get("path") || "");
    }

    window.addEventListener("beforeunload", function (e) {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }
})();
