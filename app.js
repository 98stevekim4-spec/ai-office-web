"use strict";

const CONFIG = window.AI_OFFICE_CONFIG || {};
const RELAY_URL = (CONFIG.RELAY_URL || "").replace(/\/$/, "");
const TOKEN_KEY = "ai-office-session-token";
const MODE_KEY = "ai-office-mode";
const TURNS_KEY = "ai-office-turns";

const $ = (id) => document.getElementById(id);

let officeTimer = null;
let roomTimer = null;
let officeTarget = "muse";
let ackedShown = new Set();

// ---------------------------------------------------------------------------
// 공통
// ---------------------------------------------------------------------------

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

function sessionToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

async function api(path, options = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
  const token = sessionToken();
  if (token) headers["Authorization"] = "Bearer " + token;
  const resp = await fetch(RELAY_URL + path, Object.assign({}, options, { headers }));
  if (resp.status === 401) {
    showLogin("세션이 만료됐어요. 다시 로그인해 주세요.");
    throw new Error("unauthorized");
  }
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error("HTTP " + resp.status + " " + body);
  }
  return resp.json();
}

// ---------------------------------------------------------------------------
// 로그인
// ---------------------------------------------------------------------------

function showLogin(message) {
  sessionStorage.removeItem(TOKEN_KEY);
  stopPolling();
  $("app-screen").hidden = true;
  $("login-screen").hidden = false;
  const err = $("login-error");
  if (message) {
    err.textContent = message;
    err.hidden = false;
  } else {
    err.hidden = true;
  }
}

function showApp() {
  $("login-screen").hidden = true;
  $("app-screen").hidden = false;
  startPolling();
  refreshOfficeReplies();
  refreshFeed();
}

async function handleGoogleCredential(response) {
  try {
    const resp = await fetch(RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!resp.ok) {
      showLogin("로그인이 허용되지 않은 계정이에요.");
      return;
    }
    const data = await resp.json();
    sessionStorage.setItem(TOKEN_KEY, data.session_token);
    showApp();
  } catch (e) {
    showLogin("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
  }
}

function initGoogleSignIn() {
  if (!window.google || !google.accounts) {
    setTimeout(initGoogleSignIn, 300);
    return;
  }
  google.accounts.id.initialize({
    client_id: CONFIG.GOOGLE_CLIENT_ID,
    callback: handleGoogleCredential,
  });
  google.accounts.id.renderButton($("google-signin-button"), {
    theme: "outline",
    size: "large",
    text: "signin_with",
  });
}

// ---------------------------------------------------------------------------
// 탭
// ---------------------------------------------------------------------------

function switchTab(which) {
  $("tab-office").classList.toggle("active", which === "office");
  $("tab-room").classList.toggle("active", which === "room");
  $("panel-office").hidden = which !== "office";
  $("panel-room").hidden = which !== "room";
}

// ---------------------------------------------------------------------------
// 탭 1: 비서실 지시
// ---------------------------------------------------------------------------

async function sendOffice() {
  const input = $("office-input");
  const message = input.value.trim();
  if (!message) return;
  $("office-status").textContent = "보내는 중…";
  try {
    await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message, target: officeTarget, meeting_turns: 1 }),
    });
    input.value = "";
    $("office-status").textContent = "보냈어요. 답변을 기다리는 중이에요.";
    refreshOfficeReplies();
  } catch (e) {
    if (e.message !== "unauthorized") $("office-status").textContent = "전송 실패: " + e.message;
  }
}

async function refreshOfficeReplies() {
  if (!sessionToken()) return;
  try {
    const data = await api("/api/muse-chat/replies");
    const box = $("office-replies");
    box.innerHTML = "";
    const newIds = [];
    for (const item of data.items) {
      const card = document.createElement("div");
      card.className = "reply-card";
      card.innerHTML =
        '<div class="question">' + escapeHtml(item.message) + "</div>" +
        '<div class="answer">' + escapeHtml(item.reply) + "</div>";
      box.appendChild(card);
      if (!item.acked && !ackedShown.has(item.id)) newIds.push(item.id);
    }
    // 화면에 표시된 답변은 즉시 ack
    if (newIds.length) {
      newIds.forEach((id) => ackedShown.add(id));
      await api("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ ids: newIds }),
      });
    }
  } catch (e) {
    /* 폴링 실패는 다음 주기에 재시도 */
  }
}

// ---------------------------------------------------------------------------
// 탭 2: 에이전트 채팅방
// ---------------------------------------------------------------------------

function meetingMode() {
  return sessionStorage.getItem(MODE_KEY) || "single";
}

function meetingTurns() {
  return parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
}

function applyMeetingControls() {
  const mode = meetingMode();
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
  $("turn-pills").hidden = mode !== "meeting";
  document.querySelectorAll(".pill").forEach((pill) => {
    pill.classList.toggle("active", parseInt(pill.dataset.turns, 10) === meetingTurns());
  });
  $("room-input").placeholder =
    mode === "meeting"
      ? "회의 주제를 입력하세요 (에이전트끼리 자동으로 주고받아요)"
      : "메시지를 입력하세요";
}

async function sendRoom() {
  const input = $("room-input");
  const message = input.value.trim();
  if (!message) return;
  const turns = meetingMode() === "meeting" ? meetingTurns() : 1;
  $("room-status").textContent = "보내는 중…";
  try {
    await api("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message, target: "muse", meeting_turns: turns }),
    });
    input.value = "";
    $("room-status").textContent = "";
    refreshFeed();
  } catch (e) {
    if (e.message !== "unauthorized") $("room-status").textContent = "전송 실패: " + e.message;
  }
}

function agentMeta(source) {
  if (source === "pickle") return { cls: "pickle", name: "피클AI", avatar: "🥒" };
  return { cls: "muse", name: "뮤즈", avatar: "✨" };
}

function turnBadge(item) {
  if (item.max_turns && item.max_turns >= 2) {
    return '<span class="turn-badge">회의 ' + item.turn_index + "/" + item.max_turns + "</span>";
  }
  return "";
}

function userBubble(text, item) {
  const row = document.createElement("div");
  row.className = "bubble-row user";
  row.innerHTML =
    '<div class="bubble-meta">' + turnBadge(item) + "<span>나</span></div>" +
    '<div class="bubble user">' + escapeHtml(text) + "</div>" +
    (item.status === "pending" ? '<div class="pending-note">다음 답변을 기다려요</div>' : "");
  return row;
}

function agentBubble(item) {
  const meta = agentMeta(item.source);
  const row = document.createElement("div");
  row.className = "bubble-row agent";
  row.innerHTML =
    '<div class="bubble-meta"><span class="avatar">' + meta.avatar + "</span><span>" +
    meta.name + "</span>" + turnBadge(item) + "</div>" +
    '<div class="bubble ' + meta.cls + '">' + escapeHtml(item.reply) + "</div>";
  return row;
}

function relayBadge(item) {
  const meta = agentMeta(item.source);
  const badge = document.createElement("div");
  badge.className = "relay-badge";
  badge.textContent =
    "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + meta.name + "에게 전달 중";
  return badge;
}

function renderFeed(items) {
  const feed = $("chat-feed");
  feed.innerHTML = "";
  for (const item of items) {
    const isMeeting = item.max_turns && item.max_turns >= 2;
    if (isMeeting && item.turn_index >= 2) {
      // 2턴부터의 릴레이 메시지는 노란 말풍선 대신 가운데 배지
      feed.appendChild(relayBadge(item));
    } else {
      let text = item.message || "";
      if (isMeeting && item.turn_index === 1) {
        // "[자동 회의 1/N] 주제: " 헤더를 떼고 주제 텍스트만 표시
        text = text.replace(/^\[자동 회의 1\/\d+\]\s*주제:\s*/, "");
      }
      feed.appendChild(userBubble(text, item));
    }
    if (item.status === "done" && item.reply) {
      feed.appendChild(agentBubble(item));
    }
  }
  feed.scrollTop = feed.scrollHeight;
}

async function refreshFeed() {
  if (!sessionToken()) return;
  try {
    const data = await api("/api/agent-chat/feed");
    renderFeed(data.items);
  } catch (e) {
    /* 다음 주기에 재시도 */
  }
}

// ---------------------------------------------------------------------------
// 폴링 / 초기화
// ---------------------------------------------------------------------------

function startPolling() {
  stopPolling();
  officeTimer = setInterval(refreshOfficeReplies, 25000);
  roomTimer = setInterval(refreshFeed, 28000);
}

function stopPolling() {
  if (officeTimer) clearInterval(officeTimer);
  if (roomTimer) clearInterval(roomTimer);
  officeTimer = roomTimer = null;
}

document.addEventListener("DOMContentLoaded", () => {
  initGoogleSignIn();

  $("logout-button").addEventListener("click", () => showLogin());
  $("tab-office").addEventListener("click", () => switchTab("office"));
  $("tab-room").addEventListener("click", () => switchTab("room"));

  document.querySelectorAll(".target-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      officeTarget = btn.dataset.target;
      document.querySelectorAll(".target-btn").forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
    });
  });

  $("office-send").addEventListener("click", sendOffice);
  $("office-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendOffice();
  });

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      sessionStorage.setItem(MODE_KEY, btn.dataset.mode);
      applyMeetingControls();
    });
  });
  document.querySelectorAll(".pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      sessionStorage.setItem(TURNS_KEY, pill.dataset.turns);
      applyMeetingControls();
    });
  });

  $("room-send").addEventListener("click", sendRoom);
  $("room-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendRoom();
  });

  applyMeetingControls();
  if (sessionToken()) showApp();
});
