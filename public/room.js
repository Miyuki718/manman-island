"use strict";

const get = (id) => document.getElementById(id);
const loginForm = get("login-form");
const setupForm = get("setup-form");
const messageForm = get("message-form");
const messageText = get("message-text");
const messageVisibility = get("message-visibility");
const startup = get("startup");
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
let user = null;
let setupRequired = false;
let view = null;
let messagesRequest = 0;

function feedback(element, text = "", error = false) {
  element.textContent = text;
  element.hidden = !text;
  element.classList.toggle("error", error);
}

async function request(path, { method = "GET", body } = {}) {
  const headers = { Accept: "application/json" };

  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    headers["X-Room-Request"] = "1";
  }

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin"
    });
  } catch {
    throw new Error("暂时连不上小岛，请检查网络后重试。");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    if (response.ok && response.status === 204) return {};
    throw new Error("服务器暂时没有返回结果，请重试。");
  }

  if (!response.ok) {
    const error = new Error(result.error || "这次没办成，请重试。");
    error.status = response.status;
    throw error;
  }

  return result;
}

function formData(form) {
  return Object.fromEntries(new FormData(form));
}

function updateVisibilityHint() {
  get("public-note-reminder").hidden = messageVisibility.value !== "public";
}

function countMessage() {
  get("message-count").textContent = messageText.value.length + " / 500";
}

function resetOwnerContent() {
  get("message-list").replaceChildren();
  get("current-user").textContent = "";
  get("welcome-name").textContent = "";
  get("message-empty").hidden = true;
  messageForm.reset();
  updateVisibilityHint();
  countMessage();
  feedback(get("message-feedback"));
  feedback(get("inbox-feedback"));
}

function show(nextView, moveFocus = true) {
  ++messagesRequest;
  if (nextView !== "room") resetOwnerContent();
  if (nextView !== "guest") {
    get("public-message-list").replaceChildren();
    get("public-message-empty").hidden = true;
    feedback(get("guest-feedback"));
  }

  view = nextView;
  const url = new URL(location.href);
  if (view === "guest") {
    url.searchParams.set("view", "guest");
    if (url.hash === "#letters") url.hash = "";
  } else {
    url.searchParams.delete("view");
    if (url.hash === "#public-letters") url.hash = "";
  }
  if (url.href !== location.href) history.replaceState(null, "", url);
  startup.hidden = true;
  get("entry").hidden = view !== "entry";
  get("room").hidden = view !== "room";
  get("guest").hidden = view !== "guest";
  get("account-actions").hidden = view !== "room";
  get("sign-in-panel").hidden = !(!setupRequired && view === "entry");
  get("setup-panel").hidden = !(setupRequired && view === "entry");

  if (view === "room") {
    get("current-user").textContent = user.name;
    get("welcome-name").textContent = user.name;
    loadMessages();
  } else if (view === "guest") {
    loadMessages();
  }

  if (moveFocus) {
    const headings = {
      room: "room-title",
      guest: "guest-title",
      entry: setupRequired ? "setup-title" : "login-title"
    };
    get(headings[view]).focus();
  }
}

function messageElement(message, readOnly) {
  const item = document.createElement("li");
  item.className = "message";

  const meta = document.createElement("div");
  meta.className = "message-meta";
  const author = document.createElement("strong");
  author.textContent = message.name || "岛主";

  const date = new Date(message.createdAt);
  meta.append(author);
  if (!Number.isNaN(date.valueOf())) {
    const time = document.createElement("time");
    time.dateTime = date.toISOString();
    time.textContent = dateFormat.format(date);
    meta.append(time);
  }

  if (!readOnly) {
    const badge = document.createElement("span");
    badge.className = "visibility-badge";
    if (message.visibility === "public") {
      badge.classList.add("public");
      badge.textContent = "公开";
    } else {
      badge.textContent = "私密";
    }
    meta.append(badge);
  }

  const text = document.createElement("p");
  text.className = "message-text";
  text.textContent = message.text;
  item.append(meta, text);

  if (!readOnly && message.author === user.id) {
    item.classList.add("own");
    const remove = document.createElement("button");
    remove.className = "text-button";
    remove.type = "button";
    remove.textContent = "删除";
    remove.addEventListener("click", () => removeMessage(message.id, remove));
    item.append(remove);
  }

  return item;
}

async function loadMessages() {
  const readOnly = view === "guest";
  const list = get(readOnly ? "public-message-list" : "message-list");
  const empty = get(readOnly ? "public-message-empty" : "message-empty");
  const status = get(readOnly ? "guest-feedback" : "inbox-feedback");
  const refresh = get(readOnly ? "refresh-public-messages" : "refresh-messages");
  const requestId = ++messagesRequest;
  refresh.disabled = true;
  feedback(status, "正在读信…");

  try {
    const { messages } = await request(readOnly ? "/api/guest/messages" : "/api/messages");
    if (requestId !== messagesRequest) return;

    const items = messages.slice().reverse().map((message) => messageElement(message, readOnly));
    list.replaceChildren(...items);
    empty.hidden = items.length > 0;
    feedback(status);
  } catch (error) {
    if (requestId !== messagesRequest) return;
    if (!readOnly && error.status === 401) {
      backToLogin("登录已到期，请重新登岛。");
      return;
    }
    feedback(status, error.message, true);
  } finally {
    refresh.disabled = false;
  }
}

function backToLogin(message) {
  user = null;
  setupRequired = false;
  show("entry");
  feedback(get("login-feedback"), message);
}

async function removeMessage(id, button) {
  if (!window.confirm("删除这条留言？")) return;
  button.disabled = true;

  try {
    await request("/api/messages/" + encodeURIComponent(id), { method: "DELETE" });
    if (view === "room") await loadMessages();
  } catch (error) {
    if (view !== "room") return;
    if (error.status === 401) return backToLogin("登录已到期，请重新登岛。");
    feedback(get("inbox-feedback"), error.message, true);
  } finally {
    button.disabled = false;
  }
}

function handleForm(form, status, action) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = event.submitter || form.querySelector("button[type=submit]");
    submit.disabled = true;
    feedback(status);
    try {
      await action(formData(form));
    } catch (error) {
      if (form === messageForm && view !== "room") return;
      if (form === messageForm && error.status === 401) {
        return backToLogin("登录已到期，请重新登岛。");
      }
      feedback(status, error.message, true);
    } finally {
      submit.disabled = false;
    }
  });
}

handleForm(loginForm, get("login-feedback"), async (body) => {
  const result = await request("/api/login", { method: "POST", body });
  loginForm.reset();
  user = result.user;
  show("room");
});

handleForm(setupForm, get("setup-feedback"), async (body) => {
  const result = await request("/api/setup", { method: "POST", body });
  setupForm.reset();
  setupRequired = false;
  user = result.user || null;
  show(user ? "room" : "entry");
  if (!user) feedback(get("login-feedback"), "两个账号已创建，可以登录了。");
});

handleForm(messageForm, get("message-feedback"), async (body) => {
  body.text = body.text.trim();
  if (!body.text) throw new Error("写一点内容再投进邮筒吧。");

  await request("/api/messages", { method: "POST", body });
  if (view !== "room") return;
  messageForm.reset();
  updateVisibilityHint();
  countMessage();
  feedback(get("message-feedback"), body.visibility === "public" ? "公开留言已发出。" : "私密留言已发出。");
  await loadMessages();
});

messageText.addEventListener("input", countMessage);
messageVisibility.addEventListener("change", updateVisibilityHint);
get("refresh-messages").addEventListener("click", loadMessages);
get("refresh-public-messages").addEventListener("click", loadMessages);
get("guest-entry").addEventListener("click", () => show("guest"));
get("preview-guest").addEventListener("click", () => show("guest"));
get("guest-back").addEventListener("click", () => show(user ? "room" : "entry"));

get("logout").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request("/api/logout", { method: "POST" });
    backToLogin("你已退出登录。");
  } catch (error) {
    feedback(get("inbox-feedback"), error.message, true);
  } finally {
    button.disabled = false;
  }
});

async function openRoom() {
  try {
    const session = await request("/api/session");
    user = session.user;
    setupRequired = session.setupRequired;
    const guestRequested = new URLSearchParams(location.search).get("view") === "guest";
    show(guestRequested ? "guest" : user ? "room" : "entry", false);
  } catch (error) {
    feedback(startup, error.message + " 你也可以刷新此页重新试。", true);
  }
}

openRoom();



