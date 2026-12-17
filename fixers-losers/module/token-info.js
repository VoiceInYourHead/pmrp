/**
 * Панель информации о токене — часть HUD токена.
 *
 * Двойной клик по токену (вместо открытия листа) приближает камеру к нему и выводит справа от токена,
 * под тегом с именем, панель с краткой информацией:
 *   - статус-эффекты (в том числе с количеством 0);
 *   - особенности вида;
 *   - модификаторы снаряжения (с пометкой, от какого снаряжения);
 *   - триггеры атак (с пометкой, от какой атаки).
 * Каждая запись сворачивается: по умолчанию видны только названия, описание раскрывается нажатием.
 * Длинное содержимое прокручивается внутри панели.
 *
 * Кнопка «Открыть лист» видна только тем, у кого есть права владельца на персонажа/НПС. Саму панель видят все
 * пользователи, даже без прав на лист.
 * Повторный двойной клик по тому же токену, кнопка ✕, Esc или снятие выделения закрывают панель.
 *
 * Сама панель — HTML-элемент поверх сцены, который привязан к экранным координатам токена и
 * следует за ним при панорамировании и масштабировании.
 */

import { findRace } from "./sheets/races.js";
import { statusIcon } from "./sheets/statuses.js";
import { getFrame, syncHud, canView } from "./token-hud.js";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[c]));
const br = (value) => esc(value).replace(/\n/g, "<br>");

/** Размер панели на экране (px) и сдвиг токена от центра при приближении */
const PANEL_WIDTH = 340;
const TOKEN_SHIFT = 190;

/** Текущая открытая панель: { token, el, open: Set<string> } */
let current = null;

/* -------------------------------------------- */
/*  Данные                                      */
/* -------------------------------------------- */

function collectInfo(actor) {
  const sorted = (type) => actor.items
    .filter((item) => item.type === type)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

  const statuses = sorted("status").map((item) => ({
    key: `st:${item.id}`,
    icon: statusIcon(item),
    name: item.name,
    count: Number(item.system?.count) || 0,
    description: item.system?.description ?? ""
  }));

  const race = findRace(actor);
  const traits = (race?.system?.traits ?? []).map((trait, index) => ({
    key: `tr:${race.id}:${index}`,
    name: trait?.name || "Особенность",
    description: trait?.description ?? ""
  }));

  const modifiers = sorted("equipment").flatMap((item) =>
    (item.system?.modifiers ?? []).map((modifier, index) => ({
      key: `md:${item.id}:${index}`,
      name: modifier?.name || "Модификатор",
      cost: Math.max(0, Math.floor(Number(modifier?.cost) || 0)),
      source: item.name,
      description: modifier?.description ?? ""
    })));

  const triggers = sorted("attack").flatMap((item) =>
    (item.system?.triggers ?? []).map((trigger, index) => ({
      key: `tg:${item.id}:${index}`,
      name: trigger?.name || "Триггер",
      cost: Math.max(0, Math.floor(Number(trigger?.cost) || 0)),
      source: item.name,
      condition: trigger?.condition ?? "",
      effect: trigger?.effect ?? ""
    })));

  return { statuses, race, traits, modifiers, triggers };
}

/* -------------------------------------------- */
/*  Разметка                                    */
/* -------------------------------------------- */

function entry(key, open, summaryHtml, bodyHtml) {
  if (!bodyHtml) return `<div class="fl-ti-item no-body">${summaryHtml}</div>`;
  return `<details class="fl-ti-item" data-key="${esc(key)}"${open.has(key) ? " open" : ""}>
    <summary>${summaryHtml}</summary><div class="fl-ti-desc">${bodyHtml}</div></details>`;
}

function section(title, count, itemsHtml, extraClass = "") {
  if (!itemsHtml) return "";
  return `<section class="fl-ti-sec ${extraClass}"><h4>${esc(title)}<span class="fl-ti-n">${count}</span></h4>${itemsHtml}</section>`;
}

function buildBody(actor, open) {
  const info = collectInfo(actor);

  const statuses = info.statuses.map((s) => entry(
    s.key, open,
    `<img class="fl-ti-icon" src="${esc(s.icon)}" alt=""><span class="fl-ti-name">${esc(s.name)}</span>`
      + `<span class="fl-ti-count${s.count ? "" : " zero"}">${s.count}</span>`,
    String(s.description).trim() ? br(s.description) : ""
  )).join("");

  const traits = info.traits.map((t) => entry(
    t.key, open,
    `<span class="fl-ti-name">${esc(t.name)}</span>`,
    String(t.description).trim() ? br(t.description) : ""
  )).join("");

  const modifiers = info.modifiers.map((m) => entry(
    m.key, open,
    `<span class="fl-ti-name">${esc(m.name)}</span><span class="fl-ti-cost">${m.cost}</span>`
      + `<span class="fl-ti-src">Снаряжение: ${esc(m.source)}</span>`,
    String(m.description).trim() ? br(m.description) : ""
  )).join("");

  const triggers = info.triggers.map((t) => {
    const parts = [];
    if (String(t.condition).trim()) parts.push(`<p><b>Условие:</b> ${br(t.condition)}</p>`);
    if (String(t.effect).trim()) parts.push(`<p><b>Эффект:</b> ${br(t.effect)}</p>`);
    return entry(
      t.key, open,
      `<span class="fl-ti-name">${esc(t.name)}</span><span class="fl-ti-cost">${t.cost}</span>`
        + `<span class="fl-ti-src">Атака: ${esc(t.source)}</span>`,
      parts.join("")
    );
  }).join("");

  const html = [
    section("Статус-эффекты", info.statuses.length, statuses, "st"),
    section(info.race ? `Вид: ${info.race.name}` : "Вид", info.traits.length, traits, "tr"),
    section("Модификаторы снаряжения", info.modifiers.length, modifiers, "md"),
    section("Триггеры атак", info.triggers.length, triggers, "tg")
  ].join("");

  return html || `<p class="fl-ti-empty">Нет данных для отображения</p>`;
}

function render() {
  if (!current) return;
  const { token, el } = current;
  const actor = token.actor;
  if (!actor) return close();

  const body = el.querySelector(".fl-ti-body");
  const scroll = body?.scrollTop ?? 0;

  el.innerHTML = `
    <header class="fl-ti-head">
      <span class="fl-ti-title">Информация</span>
      ${actor.isOwner ? `<button type="button" class="fl-ti-btn fl-ti-sheet" title="Открыть лист"><i class="fa-solid fa-address-card"></i><span>Лист</span></button>` : ""}
      <button type="button" class="fl-ti-btn fl-ti-close" title="Закрыть"><i class="fa-solid fa-xmark"></i></button>
    </header>
    <div class="fl-ti-body">${buildBody(actor, current.open)}</div>`;

  el.querySelector(".fl-ti-close")?.addEventListener("click", close);
  el.querySelector(".fl-ti-sheet")?.addEventListener("click", () => actor.sheet?.render(true));
  el.querySelectorAll("details.fl-ti-item").forEach((details) => {
    details.addEventListener("toggle", () => {
      if (details.open) current?.open.add(details.dataset.key);
      else current?.open.delete(details.dataset.key);
    });
  });

  const newBody = el.querySelector(".fl-ti-body");
  if (newBody) newBody.scrollTop = scroll;
  place();
}

/* -------------------------------------------- */
/*  Положение                                   */
/* -------------------------------------------- */

/** Привязка панели к токену: справа от рамки, под тегом с именем */
function place() {
  if (!current) return;
  const { token, el } = current;
  if (token.destroyed || !canvas.ready) return;

  const frame = getFrame(token);
  const w = frame.width;
  const gap = Math.max(3, Math.round(w * 0.025));
  const th = Math.round(clamp(w * 0.13, 18, 34));

  const point = canvas.stage.toGlobal(new PIXI.Point(
    token.x + frame.right + gap * 1.5,
    token.y + frame.top + gap + th + gap * 1.5
  ));

  const view = canvas.app.view;
  const rect = view.getBoundingClientRect();
  const sx = rect.width / canvas.app.screen.width;
  const sy = rect.height / canvas.app.screen.height;
  let left = rect.left + point.x * sx;
  let top = rect.top + point.y * sy;

  // Не даём панели выйти за экран
  left = clamp(left, 8, Math.max(8, window.innerWidth - PANEL_WIDTH - 8));
  top = clamp(top, 8, Math.max(8, window.innerHeight - 160));

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.maxHeight = `${Math.max(160, window.innerHeight - top - 16)}px`;
}

/* -------------------------------------------- */
/*  Открытие и закрытие                         */
/* -------------------------------------------- */

async function open(token) {
  close();

  const el = document.createElement("aside");
  el.className = "fl-token-info";
  el.style.width = `${PANEL_WIDTH}px`;
  // Колесо и клики внутри панели не должны попадать в сцену
  for (const type of ["wheel", "pointerdown", "mousedown", "contextmenu", "dblclick"]) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  document.body.appendChild(el);

  current = { token, el, open: new Set() };
  token._flInfo = true;
  if (!token.controlled) token.control({ releaseOthers: true });
  syncHud(token);
  render();

  // Приближаем камеру: токен слегка левее центра, справа остаётся место под панель
  const frame = getFrame(token);
  const height = Math.max(frame.height, token.h ?? 0, 1);
  const maxZoom = CONFIG.Canvas?.maxZoom ?? 3;
  const scale = clamp((window.innerHeight * 0.42) / height, canvas.stage.scale.x, maxZoom);
  const center = token.center;
  await canvas.animatePan({
    x: center.x + TOKEN_SHIFT / scale,
    y: center.y,
    scale,
    duration: 600
  });
  place();
}

function close() {
  if (!current) return;
  const { token, el } = current;
  el.remove();
  current = null;
  token._flInfo = false;
  if (!token.destroyed) syncHud(token);
}

function toggle(token) {
  if (current?.token === token) close();
  else open(token);
}

/* -------------------------------------------- */
/*  Хуки                                        */
/* -------------------------------------------- */

export function registerTokenInfoHooks() {
  // Двойной клик по токену: вместо листа — приближение и панель информации
  const TokenClass = CONFIG.Token.objectClass;

  // Ядро пропускает двойной клик только тем, у кого есть право «Ограниченный доступ» на актёра.
  // Панель информации нужна всем, поэтому для персонажей и НПС разрешаем её без учёта прав.
  const originalCanView = TokenClass.prototype._canView;
  TokenClass.prototype._canView = function (user, event) {
    if (canView(this.actor)) return true;
    return originalCanView?.call(this, user, event) ?? true;
  };

  const original = TokenClass.prototype._onClickLeft2;
  TokenClass.prototype._onClickLeft2 = function (event) {
    if (canView(this.actor)) {
      toggle(this);
      return;
    }
    return original?.call(this, event);
  };

  // Панель следует за токеном при панорамировании, зуме и перемещении
  Hooks.on("canvasPan", () => place());
  Hooks.on("refreshToken", (token) => {
    if (current?.token === token) place();
  });

  // Содержимое обновляется вместе с данными
  const refresh = (actor) => {
    if (current && current.token.actor?.id === actor?.id) render();
  };
  Hooks.on("updateActor", (actor) => refresh(actor));
  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, (item) => refresh(item.parent));
  }

  // Закрытие: снято выделение, токен удалён, сцена сменилась, Esc
  Hooks.on("controlToken", (token, controlled) => {
    if (current?.token === token && !controlled) close();
  });
  Hooks.on("destroyToken", (token) => {
    if (current?.token === token) close();
  });
  Hooks.on("canvasTearDown", () => close());
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && current) close();
  });
}
