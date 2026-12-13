(function () {
  const cfg = window.APP_CONFIG || {};
  const RELAY_BASE = cfg.RELAY_BASE_URL || "";
  const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

  // State in sessionStorage
  function getSessionToken() {
    return sessionStorage.getItem("relay_session_token");
  }
  function setSessionToken(token, email) {
    sessionStorage.setItem("relay_session_token", token);
    sessionStorage.setItem("relay_user_email", email || "");
  }
  function clearSessionToken() {
    sessionStorage.removeItem("relay_session_token");
    sessionStorage.removeItem("relay_user_email");
  }

  // DOM elements
  const loginGate = document.getElementById("login-gate");
  const appShell = document.getElementById("app-shell");
  const loginError = document.getElementById("login-error");
  const userEmailSpan = document.getElementById("user-email");
  const logoutBtn = document.getElementById("logout-btn");

  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".tab-panel");

  // Directive tab
  const dirTargetPills = document.querySelectorAll("#directive-target-group .pill");
  const dirInput = document.getElementById("directive-input");
  const dirSendBtn = document.getElementById("directive-send-btn");
  const dirRefreshBtn = document.getElementById("directive-refresh-btn");
  const dirList = document.getElementById("directive-list");

  // Room tab
  const roomStatus = document.getElementById("room-status");
  const chatFeed = document.getElementById("chat-feed");
  const roomInput = document.getElementById("room-input");
  const roomSendBtn = document.getElementById("room-send-btn");
  const modeBtns = document.querySelectorAll(".mode-btn");
  const turnsPills = document.getElementById("turns-pills");
  const turnPillBtns = document.querySelectorAll(".turn-pill");
  const composerHint = document.getElementById("composer-hint");
  const roomClearBtn = document.getElementById("room-clear-btn");
  const roomRestoreBtn = document.getElementById("room-restore-btn");

  let activeDirectiveTarget = "web";
  let activeMode = sessionStorage.getItem("room_mode") || "single"; // single or meeting
  let activeMeetingTurns = parseInt(sessionStorage.getItem("room_meeting_turns") || "4", 10);
  let clearedItemsSnapshot = null;

  let directivePollingTimer = null;
  let roomPollingTimer = null;

  // Initialize Auth
  function initAuth() {
    const token = getSessionToken();
    const email = sessionStorage.getItem("relay_user_email");
    if (token) {
      showApp(email);
    } else {
      showLogin();
    }
  }

  function showLogin() {
    clearSessionToken();
    clearInterval(directivePollingTimer);
    clearInterval(roomPollingTimer);
    loginGate.hidden = false;
    loginGate.style.display = "flex";
    appShell.hidden = true;
    appShell.style.display = "none";
    renderGoogleButton();
  }

  function showApp(email) {
    loginGate.hidden = true;
    loginGate.style.display = "none";
    appShell.hidden = false;
    appShell.style.display = "flex";
    userEmailSpan.textContent = email || "";
    startPolling();
    fetchDirectives();
    fetchFeed();
  }

  // Google GSI Button
  function renderGoogleButton() {
    if (typeof google === "undefined" || !google.accounts || !google.accounts.id) {
      setTimeout(renderGoogleButton, 200);
      return;
    }
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: handleGoogleCredentialResponse,
      auto_select: false,
      ux_mode: "popup",
      itp_support: true
    });
    const wrap = document.getElementById("google-btn-wrap");
    wrap.innerHTML = "";
    google.accounts.id.renderButton(wrap, {
      theme: "outline",
      size: "large",
      width: 280,
      text: "signin_with",
      shape: "rectangular"
    });
  }

  async function handleGoogleCredentialResponse(response) {
    try {
      loginError.hidden = false;
      loginError.style.color = "#495057";
      loginError.textContent = "로그인 확인 중...";
      if (!response || !response.credential) {
        throw new Error("Google 인증 토큰을 받지 못했습니다.");
      }
      const resp = await fetch(`${RELAY_BASE}/api/auth/google`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: response.credential })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `로그인에 실패했습니다. (${resp.status})`);
      }
      const data = await resp.json();
      loginError.hidden = true;
      loginError.style.color = "";
      setSessionToken(data.token, data.email);
      showApp(data.email);
    } catch (e) {
      loginError.style.color = "#DC3545";
      loginError.textContent = e.message || "로그인 처리 중 오류가 발생했습니다.";
      loginError.hidden = false;
    }
  }

  logoutBtn.addEventListener("click", () => {
    showLogin();
  });

  // API Client with automatic 401 handling
  async function apiRequest(endpoint, options = {}) {
    const token = getSessionToken();
    if (!token) {
      showLogin();
      throw new Error("No token");
    }
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(options.headers || {})
    };
    const res = await fetch(`${RELAY_BASE}${endpoint}`, { ...options, headers });
    if (res.status === 401) {
      showLogin();
      throw new Error("Unauthorized (401)");
    }
    return res;
  }

  // Tabs
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      tabBtns.forEach((b) => b.classList.remove("active"));
      tabPanels.forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const targetId = `tab-${btn.dataset.tab}`;
      document.getElementById(targetId).classList.add("active");
    });
  });

  // Tab 1: Directive
  dirTargetPills.forEach((p) => {
    p.addEventListener("click", () => {
      dirTargetPills.forEach((pill) => pill.classList.remove("active"));
      p.classList.add("active");
      activeDirectiveTarget = p.dataset.source;
    });
  });

  dirSendBtn.addEventListener("click", async () => {
    const msg = dirInput.value.trim();
    if (!msg) return;
    try {
      dirSendBtn.disabled = true;
      const res = await apiRequest("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify({
          message: msg,
          source: activeDirectiveTarget,
          meeting_turns: 1
        })
      });
      if (res.ok) {
        dirInput.value = "";
        fetchDirectives();
      }
    } catch (e) {
      console.error(e);
    } finally {
      dirSendBtn.disabled = false;
    }
  });

  dirRefreshBtn.addEventListener("click", fetchDirectives);

  async function fetchDirectives() {
    try {
      const res = await apiRequest("/api/agent-chat/feed");
      if (!res.ok) return;
      const feed = await res.json();
      // Filter items created from directive tab or single-turn web/pickle
      const singleItems = feed.filter((it) => it.meeting_id === null);
      renderDirectives(singleItems);

      // Auto ack unacked completed items once displayed
      singleItems.forEach((it) => {
        if (it.status === "done" && !it.acked) {
          apiRequest("/api/muse-chat/ack", {
            method: "POST",
            body: JSON.stringify({ id: it.id })
          });
        }
      });
    } catch (e) {
      console.error(e);
    }
  }

  function renderDirectives(items) {
    dirList.innerHTML = "";
    if (items.length === 0) {
      dirList.innerHTML = '<p style="font-size:13px;color:#adb5bd;text-align:center;padding:20px;">등록된 지시가 없습니다.</p>';
      return;
    }
    const rev = [...items].reverse();
    rev.forEach((it) => {
      const card = document.createElement("div");
      card.className = "dir-card";
      const targetLabel = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
      const statusLabel = it.status === "pending" ? "⏳ 대기 중" : "✅ 완료";
      const createdTime = it.created_at ? new Date(it.created_at).toLocaleTimeString() : "";

      let replyHtml = "";
      if (it.status === "done" && it.reply) {
        replyHtml = `<div class="dir-reply"><strong>답변:</strong> ${escapeHtml(it.reply)}</div>`;
      }

      card.innerHTML = `
        <div class="dir-meta">
          <span>대상: <strong>${targetLabel}</strong></span>
          <span>${statusLabel} · ${createdTime}</span>
        </div>
        <div class="dir-msg">${escapeHtml(it.message)}</div>
        ${replyHtml}
      `;
      dirList.appendChild(card);
    });
  }

  // Tab 2: Agent Chat Room
  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      modeBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeMode = btn.dataset.mode;
      sessionStorage.setItem("room_mode", activeMode);
      updateComposerUI();
    });
  });

  turnPillBtns.forEach((p) => {
    p.addEventListener("click", () => {
      turnPillBtns.forEach((pill) => pill.classList.remove("active"));
      p.classList.add("active");
      activeMeetingTurns = parseInt(p.dataset.turns, 10);
      sessionStorage.setItem("room_meeting_turns", activeMeetingTurns);
      updateComposerUI();
    });
  });

  function updateComposerUI() {
    if (activeMode === "meeting") {
      turnsPills.hidden = false;
      turnPillBtns.forEach((p) => {
        p.classList.toggle("active", parseInt(p.dataset.turns, 10) === activeMeetingTurns);
      });
      composerHint.textContent = `🤝 자동 회의 모드 (${activeMeetingTurns}턴) · 뮤즈와 피클이 번갈아 의견을 조율합니다.`;
      roomInput.placeholder = `비서실에 토론할 안건을 입력하세요 (${activeMeetingTurns}턴 자동 회의)...`;
    } else {
      turnsPills.hidden = true;
      composerHint.textContent = "💬 1회 질문 모드 · 바로 한 번 답변합니다.";
      roomInput.placeholder = "비서실에 질문이나 안건을 입력하세요...";
    }
  }

  roomSendBtn.addEventListener("click", async () => {
    const text = roomInput.value.trim();
    if (!text) return;
    try {
      roomSendBtn.disabled = true;
      const isMeeting = activeMode === "meeting";
      const payload = {
        message: text,
        source: "web",
        meeting_turns: isMeeting ? activeMeetingTurns : 1,
        topic: isMeeting ? text : null
      };
      const res = await apiRequest("/api/muse-chat/send", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        roomInput.value = "";
        fetchFeed();
      }
    } catch (e) {
      console.error(e);
    } finally {
      roomSendBtn.disabled = false;
    }
  });

  // Client-side clear and restore (UI only)
  roomClearBtn.addEventListener("click", () => {
    clearedItemsSnapshot = true;
    chatFeed.innerHTML = '<p style="text-align:center;font-size:12px;color:#adb5bd;margin:auto;">화면이 정리되었습니다.</p>';
    roomRestoreBtn.hidden = false;
  });

  roomRestoreBtn.addEventListener("click", () => {
    clearedItemsSnapshot = null;
    roomRestoreBtn.hidden = true;
    fetchFeed();
  });

  async function fetchFeed() {
    if (clearedItemsSnapshot) return;
    try {
      const res = await apiRequest("/api/agent-chat/feed");
      if (!res.ok) return;
      const feed = await res.json();
      renderFeed(feed);
    } catch (e) {
      console.error(e);
    }
  }

  function renderFeed(items) {
    if (clearedItemsSnapshot) return;
    chatFeed.innerHTML = "";
    if (items.length === 0) {
      chatFeed.innerHTML = '<p style="text-align:center;font-size:13px;color:#adb5bd;margin:auto;">대화 내역이 없습니다.</p>';
      return;
    }

    let hasPending = false;

    items.forEach((it) => {
      if (it.status === "pending") hasPending = true;

      const isMeeting = it.meeting_id !== null;
      const turnIdx = it.turn_index || 1;
      const maxTurns = it.max_turns || 1;

      // 2턴 이후 중계문은 가운데 한 줄 배지로 접기 (펼치기 없음)
      if (isMeeting && turnIdx >= 2) {
        const targetAgent = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
        const badge = document.createElement("div");
        badge.className = "meeting-relay-badge";
        badge.textContent = `🤝 회의 ${turnIdx}/${maxTurns} · ${targetAgent}에게 전달 중`;
        chatFeed.appendChild(badge);

        // If this turn is done, render the responder's bubble
        if (it.status === "done" && it.reply) {
          renderResponderBubble(it);
        }
        return;
      }

      // 1턴 또는 단일 질문
      // 1턴 머리말 ([자동 회의 n/m] 주제:)은 떼고 주제 원문만 표시
      let displayMessage = it.message;
      if (isMeeting && turnIdx === 1) {
        displayMessage = displayMessage.replace(/^\[자동 회의 \d+\/\d+\]\s*[^:\n]+:\s*/, "");
      }

      // Prompt Bubble: Right side (User, #FEE500)
      const userWrap = document.createElement("div");
      userWrap.className = "msg-wrap right";
      let badgeHtml = isMeeting ? `<span class="turn-badge">회의 1/${maxTurns}</span>` : "";
      userWrap.innerHTML = `
        <div class="msg-sender-row">
          <span class="msg-avatar">👤</span>
          <span>나</span>
          ${badgeHtml}
        </div>
        <div class="bubble">${escapeHtml(displayMessage)}</div>
      `;
      chatFeed.appendChild(userWrap);

      // If done, render responder bubble
      if (it.status === "done" && it.reply) {
        renderResponderBubble(it);
      }
    });

    if (hasPending) {
      roomStatus.textContent = "다음 답변을 기다려요...";
    } else {
      roomStatus.textContent = "28초마다 동기화 중";
    }

    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  function renderResponderBubble(it) {
    // Determine speaker:
    // When turn index is 1 or odd in auto-meeting: answered by pickle or muse
    // Based on target: if it.source === "pickle", respondent is Pickle AI
    // if it.source === "agent-room" or "web", respondent is Meta Muse
    const isPickle = it.source === "pickle";
    const speakerClass = isPickle ? "pickle" : "muse";
    const speakerName = isPickle ? "피클 AI" : "메타 뮤즈";
    const avatar = isPickle ? "🥒" : "🔮";

    const respWrap = document.createElement("div");
    respWrap.className = `msg-wrap left ${speakerClass}`;
    const turnBadge = it.meeting_id ? `<span class="turn-badge">회의 ${it.turn_index}/${it.max_turns}</span>` : "";

    respWrap.innerHTML = `
      <div class="msg-sender-row">
        <span class="msg-avatar">${avatar}</span>
        <span>${speakerName}</span>
        ${turnBadge}
      </div>
      <div class="bubble">${escapeHtml(it.reply)}</div>
    `;
    chatFeed.appendChild(respWrap);
  }

  function escapeHtml(str) {
    if (!str) return "";
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function startPolling() {
    clearInterval(directivePollingTimer);
    clearInterval(roomPollingTimer);
    directivePollingTimer = setInterval(fetchDirectives, 25000);
    roomPollingTimer = setInterval(fetchFeed, 28000);
  }

  // Initialize
  updateComposerUI();
  initAuth();
})();
