/**
 * Окно боя (сбор участников, фаза инициативы, фаза разрешения) и окно столкновения.
 * Только отображение и отправка команд: состояние и правила — в state.js и logic.js.
 */
import {
  getCombat, send, controls, declarations, currentEntry, entryStatus, currentAction,
  actionTokens, clashControllers, attackCost, coinTotal, counterTargets, isPlayer
} from "./state.js";
import { pairDeclarations, combatKey } from "./logic.js";
import { readSlots } from "../token-actions.js";
import { domIcon, iconOf, attackTipHtml } from "../token-attacks.js";
import { animateDraw } from "./coin-draw.js";
import { findRace } from "../sheets/races.js";
import { statusIcon } from "../sheets/statuses.js";
import { resistanceTagHtml } from "../resistances.js";
import { popIn, shatter, vanish } from "../apps/coin-fx.js";

const ASSET = "systems/fixers-losers/assets";
const SHIELD = `${ASSET}/effects/Clashable_Guard.png`;
const SWORD = `${ASSET}/ui_icons/SkillAttack.png`;
const UNKNOWN = { path: `${ASSET}/ui_icons/Event_Encounter_Icon.png`, contain: true };
const PALETTE = ["orange", "blue", "green", "white", "red", "yellow", "black"];
const ORDINALS = ["первое", "второе", "третье", "четвёртое", "пятое", "шестое"];

const esc = (value) => foundry.utils.escapeHTML(String(value ?? ""));
const coinCfg = (color) => CONFIG.FIXERSLOSERS.coinColors[color];
const doc = (id) => canvas.scene?.tokens.get(id);
const nameOf = (id) => doc(id)?.name ?? "—";
const mine = (id) => controls(game.user, doc(id));

const ui_ = {
  open: false,
  position: null,
  seen: null,
  /** Выбор противодействия: кто тратит и на кого */
  picking: null,
  queued: false,
  /** Свёрнутость окон — у каждого пользователя своя */
  collapsed: false,
  clashCollapsed: false,
  /** Локальное состояние окна столкновения */
  clash: null,
  dragged: null
};

/* -------------------------------------------- */
/*  Общее                                       */
/* -------------------------------------------- */

function panel(className) {
  let el = document.querySelector(`.${className}`);
  if (el) return el;
  el = document.createElement("aside");
  el.className = className;
  for (const type of ["wheel", "pointerdown", "mousedown", "dblclick", "contextmenu"]) {
    el.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type === "contextmenu" || (type === "mousedown" && event.button === 1)) event.preventDefault();
    });
  }
  document.body.appendChild(el);
  return el;
}

/** Номер действия токена, если действий несколько; иначе null */
const slotNumber = (tokenId, slotId) => {
  const slots = readSlots(doc(tokenId));
  const index = slots.findIndex((s) => s.id === slotId);
  return slots.length > 1 && index >= 0 ? index + 1 : null;
};

const tile = (tokenId, extra = "", attrs = "", number = null) => {
  const token = doc(tokenId);
  return `<div class="fl-cb-tile ${extra}" ${attrs} data-tooltip-text="${esc(token?.name ?? "")}">
    <img src="${esc(token?.texture?.src ?? "")}" alt="">${number ? `<i>${number}</i>` : ""}<span>${esc(token?.name ?? "—")}</span></div>`;
};

export function scheduleRender() {
  if (ui_.queued) return;
  ui_.queued = true;
  requestAnimationFrame(() => {
    ui_.queued = false;
    if (!canvas?.ready) return;
    const state = getCombat();
    // Окно боя видят все: открывается при сборе участников и каждой смене фазы, закрывается с концом боя
    const key = combatKey(state);
    if (key !== ui_.seen) ui_.open = !!key;
    ui_.seen = key;
    renderCombat(state);
    renderClash(state);
    markButton();
  });
}

export function markButton() {
  document.querySelector('[data-tool="flSecondAction"]')?.classList.toggle("fl-open", ui_.open);
}

export function toggleCombat() {
  ui_.open = !ui_.open;
  if (ui_.open && !getCombat() && game.user.isGM) send("create");
  scheduleRender();
  markButton();
  game.tooltip.deactivate();
}

/* -------------------------------------------- */
/*  Окно боя                                    */
/* -------------------------------------------- */

function setupHtml(state) {
  const gm = game.user.isGM;
  return `
    <p class="fl-cb-lead">${gm ? "Перетащите сюда токены, участвующие в бою" : "Мастер собирает участников боя"}</p>
    <div class="fl-cb-drop">${state.participants.map((id) => tile(id, gm ? "clickable" : "", `data-remove="${id}"`)).join("")}</div>
    ${gm ? `<button type="button" data-do="addSelected">Добавить выделенные</button>
      <button type="button" data-do="start" ${state.participants.length ? "" : "disabled"}>Начать бой</button>
      <button type="button" data-do="end">Отменить</button>` : ""}`;
}

function logLines(state) {
  const list = declarations(state);
  const { partner, redirects } = pairDeclarations(list);
  const byKey = new Map(list.map((d) => [d.key, d]));
  const lines = [];
  for (const entry of state.entries) {
    const own = state.entries.filter((e) => e.tokenId === entry.tokenId);
    const slotOrder = readSlots(doc(entry.tokenId)).map((s) => s.id);
    own.sort((a, b) => slotOrder.indexOf(a.slotId) - slotOrder.indexOf(b.slotId));
    const nth = own.length > 1 ? `<b>${ORDINALS[own.indexOf(entry)] ?? `${own.indexOf(entry) + 1}-е`}</b> ` : "";
    const who = `<b>${esc(nameOf(entry.tokenId))}</b> использует своё ${nth}действие`;
    const d = byKey.get(entry.key);
    if (!d) {
      if (entryStatus(state, entry) === "skipped") lines.push(`<b>${esc(nameOf(entry.tokenId))}</b> пропускает действие`);
      continue;
    }
    const aimed = d.targetSlotId ? slotNumber(d.targetId, d.targetSlotId) : null;
    const from = redirects.get(d.key);
    const rival = byKey.get(partner.get(d.key));
    // Перехват, который позже забрал более быстрый, в redirects уже не числится
    if (from && rival) lines.push(`${who}, чтобы перевести атаку <b>${esc(nameOf(rival.tokenId))}</b>${slotNumber(rival.tokenId, rival.slotId) ? ` (действие ${slotNumber(rival.tokenId, rival.slotId)})` : ""} с <b>${esc(nameOf(from))}</b> на себя`);
    else lines.push(`${who}, чтобы атаковать <b>${esc(nameOf(d.targetId))}</b>${aimed ? ` (действие ${aimed})` : ""}`);
  }
  return lines;
}

function initiativeHtml(state) {
  const current = currentEntry(state);
  const row = state.entries.map((entry) => {
    const status = entry === current ? "current" : entryStatus(state, entry);
    const skipped = game.user.isGM && state.skipped.includes(entry.key);
    return `<div class="fl-cb-init"><b>${entry.speed}</b>${tile(entry.tokenId, `${status}${skipped ? " clickable" : ""}`,
      skipped ? `data-unskip="${entry.key}"` : "", slotNumber(entry.tokenId, entry.slotId))}</div>`;
  }).join("");
  const myTurn = current && mine(current.tokenId);
  return `
    <h3>Фаза инициативы <small>круг ${state.round}</small></h3>
    <div class="fl-cb-row">${row}</div>
    <div class="fl-cb-turn">
      <span>${current ? `Ход: <b>${esc(nameOf(current.tokenId))}</b>` : "Все действия заявлены"}</span>
      ${myTurn ? `<button type="button" data-do="skip" data-key="${current.key}">Пропустить ход</button>` : ""}
    </div>
    <h4>Логи действий</h4>
    <div class="fl-cb-log">${logLines(state).map((line) => `<p>${line}</p>`).join("")}</div>
    ${game.user.isGM ? `<button type="button" data-do="toResolve">Перейти к фазе разрешения</button>
      <button type="button" data-do="end">Завершить бой</button>` : ""}
    ${rosterHtml(state)}`;
}

/** Состав боя с кнопками удаления (только мастер) */
const rosterHtml = (state) => (game.user.isGM
  ? `<h4>Участники</h4><div class="fl-cb-roster">${state.participants.map((id) => `<div>${tile(id)}
      <button type="button" data-kick="${id}" title="Убрать из боя" aria-label="Убрать из боя">✕</button></div>`).join("")}</div>`
  : "");

/** Противодействия актёра; без карточек — три базовых типа */
function countersOf(tokenId) {
  const types = CONFIG.FIXERSLOSERS.counterTypes;
  const owned = doc(tokenId)?.actor?.items.filter((i) => i.type === "counter") ?? [];
  if (owned.length) return owned.map((i) => ({ itemId: i.id, name: i.name, type: types[i.system.counterType] ? i.system.counterType : "dodge", text: i.system.description ?? "" }));
  return Object.entries(types).map(([type, name]) => ({ name, type, text: "" }));
}

const COUNTER_ICONS = {
  dodge: `${ASSET}/effects/Haste.png`,
  block: SHIELD,
  lunge: SWORD
};

/** Карточка противодействия: значок, название, тип, описание */
function counterCard(counter, { tag = "div", attrs = "", note = "" } = {}) {
  const text = String(counter.text ?? "").replace(/<[^>]*>/g, " ").trim();
  return `<${tag} class="fl-card-x counter" ${attrs}>
    <span class="fl-card-head"><img src="${COUNTER_ICONS[counter.type] ?? SHIELD}" alt=""><b>${esc(counter.name)}</b>
      <em>${esc(CONFIG.FIXERSLOSERS.counterTypes[counter.type])}</em></span>
    ${note ? `<span class="fl-card-note">${note}</span>` : ""}
    ${text ? `<span class="fl-card-text">${esc(text)}</span>` : ""}
  </${tag}>`;
}

/** Щиток под тем, на кого потрачено противодействие */
const counterChip = (userId, counter) => `
  <div class="fl-cb-shield" data-uncounter="${userId}">
    <img src="${SHIELD}" alt="Противодействие"><span>${esc(nameOf(userId))}</span></div>`;

/** Подсказка щитка карточкой */
function shieldTip(userId) {
  const state = getCombat();
  const counter = state?.counters?.[userId];
  if (!counter) return "";
  return counterCard(counter, {
    note: `Тратит <b>${esc(nameOf(userId))}</b> → на <b>${esc(nameOf(counter.targetId))}</b>${mine(userId) && !state.clash ? " · ПКМ — отменить" : ""}`
  });
}

/** Шаги выбора: на кого тратить (если игроков в действии двое), затем чем */
function pickerHtml(state, current, free) {
  const picking = ui_.picking;
  if (!picking || !current || !free.includes(picking.user)) return "";
  const targets = counterTargets(current);
  const target = targets.includes(picking.target) ? picking.target : targets.length === 1 ? targets[0] : null;
  if (!target) {
    return `<div class="fl-cb-picker"><h4>${esc(nameOf(picking.user))}: на кого потратить?</h4>
      <div class="fl-cb-targets">${targets.map((id) => tile(id, "clickable", `data-target="${id}"`)).join("")}</div></div>`;
  }
  picking.target = target;
  return `<div class="fl-cb-picker"><h4>${esc(nameOf(picking.user))} → ${esc(nameOf(target))}</h4>
    ${countersOf(picking.user).map((c, index) => counterCard(c, { tag: "button", attrs: `type="button" data-do="counter" data-index="${index}"` })).join("")}</div>`;
}

function resolveHtml(state) {
  const current = currentAction(state);
  const free = state.participants.filter((id) => isPlayer(canvas.scene, id) && !state.counters[id]);
  const possible = !!current && !state.clash && counterTargets(current).length > 0;

  const actions = state.actions.map((action) => {
    const [left, right] = actionTokens(action);
    const done = state.done.includes(action.id);
    const under = (tokenId) => Object.entries(state.counters)
      .filter(([, c]) => c.actionId === action.id && c.targetId === tokenId)
      .map(([id, c]) => counterChip(id, c)).join("");
    const may = action === current && !state.clash && (game.user.isGM || [left, right].some(mine));
    const rightNumber = action.b ? slotNumber(right, action.b.slotId) : action.a.targetSlotId ? slotNumber(right, action.a.targetSlotId) : null;
    return `<div class="fl-cb-action${done ? " done" : ""}${action === current ? " current" : ""}">
      <div>${tile(left, "", "", slotNumber(left, action.a.slotId))}${under(left)}</div>
      <div class="fl-cb-verb">Атакует<small class="${action.b ? "clash" : "solo"}">${action.b ? "Столкновение" : "Односторонне"}</small></div>
      <div>${tile(right, "", "", rightNumber)}${right === left ? "" : under(right)}</div>
    </div>
    <button type="button" class="fl-cb-sword" data-do="resolve" ${may ? "" : "disabled"} aria-label="Разрешить действие"><img src="${SWORD}" alt=""></button>
    ${action === current && game.user.isGM ? `<button type="button" class="fl-cb-pass" data-do="skipAction" data-action="${action.id}">Пропустить</button>` : ""}`;
  }).join(`<div class="fl-cb-down">▼</div>`);

  return `
    <h3>Фаза разрешения <small>круг ${state.round}</small></h3>
    <div class="fl-cb-row">${free.map((id) => tile(id, possible && mine(id) ? "clickable" : "", `data-pick="${id}"`)).join("")}</div>
    <p class="fl-cb-lead">Неиспользованные противодействия</p>
    ${pickerHtml(state, current, free)}
    <h4>Действия</h4>
    <div class="fl-cb-log fl-cb-actions">${actions || "<p>Ни одного действия не заявлено</p>"}</div>
    ${game.user.isGM ? `<div class="fl-cb-buttons"><button type="button" data-do="end">Завершить бой</button>
      <button type="button" data-do="newRound">Новый круг</button></div>` : ""}
    ${rosterHtml(state)}`;
}

function renderCombat(state) {
  if (!ui_.open) {
    if (document.querySelector(".fl-combat")) hideTip();
    return document.querySelector(".fl-combat")?.remove();
  }
  const fresh = !document.querySelector(".fl-combat");
  const el = panel("fl-combat");
  const scroll = el.querySelector(".fl-cb-log")?.scrollTop;
  const body = !state ? `<p class="fl-cb-lead">Бой не начат</p>`
    : state.phase === "setup" ? setupHtml(state)
      : state.phase === "init" ? initiativeHtml(state) : resolveHtml(state);
  el.innerHTML = `<header><span>Бой</span><span>
      <button type="button" data-do="collapse" aria-label="${ui_.collapsed ? "Развернуть" : "Свернуть"}">${ui_.collapsed ? "▢" : "—"}</button>
      <button type="button" data-do="close" aria-label="Закрыть">✕</button></span></header>
    ${ui_.collapsed ? "" : `<div class="fl-cb-body">${body}</div>`}`;
  const log = el.querySelector(".fl-cb-log");
  if (log && scroll !== undefined) log.scrollTop = scroll;

  if (fresh) {
    el.addEventListener("click", onCombatClick);
    el.addEventListener("contextmenu", (event) => {
      const id = event.target.closest("[data-uncounter]")?.dataset.uncounter;
      if (id) send("uncounter", { tokenId: id });
    });
    el.addEventListener("pointerdown", startMove);
    bindShieldTips(el);
  }
  const { left, top } = ui_.position ?? { left: 96, top: 70 };
  moveTo(el, left, top);
}

/** Окно не выходит за нижний край: высота подстраивается под положение */
function moveTo(el, left, top) {
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.maxHeight = `${Math.max(220, window.innerHeight - top - 8)}px`;
}

function bindShieldTips(el) {
  el.addEventListener("pointerover", (event) => {
    const shield = event.target.closest("[data-uncounter]");
    if (!shield) return hideTip();
    showTip(shieldTip(shield.dataset.uncounter), shield.getBoundingClientRect());
  });
  el.addEventListener("pointerleave", hideTip);
}

function onCombatClick(event) {
  const state = getCombat();
  const remove = event.target.closest("[data-remove]");
  if (remove && game.user.isGM) return send("remove", { tokenIds: [remove.dataset.remove] });
  const kick = event.target.closest("[data-kick]");
  if (kick) {
    const tokenId = kick.dataset.kick;
    return foundry.applications.api.DialogV2.confirm({ window: { title: "Бой" }, content: `<p>Убрать «${esc(nameOf(tokenId))}» из боя вместе с его действиями?</p>` })
      .then((yes) => yes && send("kick", { tokenId }));
  }
  const unskip = event.target.closest("[data-unskip]");
  if (unskip) return send("unskip", { key: unskip.dataset.unskip });
  const pick = event.target.closest("[data-pick].clickable");
  if (pick) {
    ui_.picking = ui_.picking?.user === pick.dataset.pick ? null : { user: pick.dataset.pick, target: null };
    return scheduleRender();
  }
  const target = event.target.closest("[data-target]");
  if (target && ui_.picking) {
    ui_.picking.target = target.dataset.target;
    return scheduleRender();
  }
  const button = event.target.closest("[data-do]");
  if (!button || button.disabled) return;
  switch (button.dataset.do) {
    case "close": return toggleCombat();
    case "collapse":
      ui_.collapsed = !ui_.collapsed;
      return scheduleRender();
    case "skipAction": return send("skipAction", { actionId: button.dataset.action });
    case "addSelected": return send("add", { tokenIds: canvas.tokens.controlled.map((t) => t.id) });
    case "skip": return send("skip", { key: button.dataset.key });
    case "counter": {
      const { user, target } = ui_.picking;
      ui_.picking = null;
      hideTip();
      return send("counter", { tokenId: user, targetId: target, counter: countersOf(user)[Number(button.dataset.index)] });
    }
    case "end":
      if (state?.phase !== "setup") {
        return foundry.applications.api.DialogV2.confirm({ window: { title: "Бой" }, content: "<p>Завершить бой и убрать все стрелки?</p>" })
          .then((yes) => yes && send("end"));
      }
      ui_.open = false;
      return send("end");
    default: return send(button.dataset.do);
  }
}

/** Окно можно перетаскивать за заголовок */
function startMove(event) {
  const head = event.target.closest("header");
  if (!head || event.button !== 0 || event.target.closest("button")) return;
  const el = event.currentTarget;
  const dx = event.clientX - el.offsetLeft;
  const dy = event.clientY - el.offsetTop;
  const move = (e) => {
    ui_.position = {
      left: Math.max(0, Math.min(window.innerWidth - el.offsetWidth, e.clientX - dx)),
      top: Math.max(0, Math.min(window.innerHeight - 220, e.clientY - dy))
    };
    moveTo(el, ui_.position.left, ui_.position.top);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/* -------------------------------------------- */
/*  Окно столкновения                           */
/* -------------------------------------------- */

const attackOf = (side) => (side.attackId ? doc(side.tokenId)?.actor?.items.get(side.attackId) : null) ?? null;

function initClashUi(state) {
  const clash = state.clash;
  const action = state.actions.find((a) => a.id === clash.actionId);
  ui_.clashCollapsed = false; // новое столкновение показывается развёрнутым
  const oneSided = !action.b;
  const attackerIndex = clash.sides.findIndex((s) => s.tokenId === action.a.tokenId);
  const attack = attackOf(clash.sides[attackerIndex]);
  return {
    actionId: clash.actionId,
    round: state.round,
    oneSided,
    amount: oneSided && attack ? String((Number(attack.system.damage) || 0) * 2) : "",
    target: clash.sides[1 - attackerIndex].tokenId,
    finishing: false,
    light: {},
    editing: null
  };
}

function suggestedLight(state, tokenId) {
  const action = state.actions.find((a) => a.id === state.clash.actionId);
  const side = state.clash.sides.find((s) => s.tokenId === tokenId);
  const attack = side && attackOf(side);
  let value = 0;
  if (attack) value = action.b ? attackCost(attack) : Math.max(1, attackCost(attack) - coinTotal(attack));
  if (state.counters[tokenId]?.actionId === action.id) value += 1;
  return value;
}

/** Карточка триггера в стиле листа персонажа: заголовок, по нажатию — условие и эффект */
function triggerCard(kind, source, name, rows, cost = "") {
  const body = rows.filter(([, text]) => String(text ?? "").trim())
    .map(([label, text]) => `<div class="fl-card-row">${label ? `<label class="${label === "Условие" ? "cond" : label === "Эффект" ? "eff" : ""}">${label}</label>` : ""}<span>${esc(String(text).trim())}</span></div>`).join("");
  return `<details class="fl-card-x ${kind}" data-key="${esc(`${source}:${name}`)}">
    <summary class="fl-card-head"><b>${esc(name)}</b>${String(cost ?? "").trim() ? `<i title="Стоимость">${esc(cost)}</i>` : ""}<em>${esc(source)}</em></summary>
    ${body || `<div class="fl-card-row"><span>Без описания</span></div>`}
  </details>`;
}

function triggersHtml(tokenId, attack) {
  const actor = doc(tokenId)?.actor;
  if (!actor) return "";
  const fromTrigger = (kind, source) => (t) => triggerCard(kind, source, t?.name || "Триггер",
    [["Условие", t?.condition], ["Эффект", t?.effect]], t?.cost);
  const group = (title, cards) => (cards.length ? `<h5>${title}</h5>${cards.join("")}` : "");
  return [
    group("Атака", (attack?.system?.triggers ?? []).map(fromTrigger("attack", attack?.name))),
    group("Снаряжение", actor.items.filter((i) => i.type === "equipment").flatMap((i) => (i.system.triggers ?? []).map(fromTrigger("gear", i.name)))),
    group("Вид", (findRace(actor)?.system?.traits ?? []).map((t) => triggerCard("race", "Особенность", t?.name || "Особенность", [["", t?.description]])))
  ].join("") || `<p class="fl-card-empty">Нет триггеров</p>`;
}

/** Противодействие, потраченное на участника в этом столкновении: триггеры его карточки */
function counterTriggers(state, tokenId) {
  return Object.entries(state.counters ?? {})
    .filter(([, c]) => c.actionId === state.clash.actionId && c.targetId === tokenId)
    .map(([userId, c]) => {
      const triggers = doc(userId)?.actor?.items.get(c.itemId)?.system?.triggers ?? [];
      const cards = triggers.map((t) => triggerCard("counter", c.name, t?.name || "Триггер",
        [["Условие", t?.condition], ["Эффект", t?.effect]], t?.cost)).join("");
      return `<h5>Противодействие</h5>${cards || counterCard(c)}`;
    }).join("");
}

const statusesOf = (tokenId) => (doc(tokenId)?.actor?.items.filter((i) => i.type === "status" && Number(i.system.count) > 0) ?? [])
  .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

/** Травмы и истощение — не предметы-статусы, поэтому название и описание у них фиксированные */
const CONDITIONS = {
  trauma: {
    name: "Травма", icon: "Crippling_Injury",
    text: "[Базовое]:\n- понижает все сопротивления на 1 за каждый стак",
    count: (actor) => Number(actor?.system?.health?.trauma) || 0
  },
  exhaustion: {
    name: "Истощение", icon: "Stressed",
    text: "[Базовое]:\n- добавляет 1 чёрную монету в пул за каждый стак",
    count: (actor) => (actor?.type === "character" ? Number(actor.system.exhaustion?.value) || 0 : 0)
  }
};

/** Значки стороны: травмы, истощение, затем статус-эффекты (как в ряду под токеном) */
function effectsOf(tokenId) {
  const actor = doc(tokenId)?.actor;
  const conditions = Object.entries(CONDITIONS).map(([id, c]) => ({
    id, name: c.name, count: c.count(actor), text: c.text,
    icon: `systems/${game.system.id}/assets/effects/${c.icon}.png`
  }));
  const statuses = statusesOf(tokenId).map((item) => ({
    id: item.id, name: item.name, count: Number(item.system.count), icon: statusIcon(item),
    text: String(item.system.description ?? "").replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]*>/g, "").trim()
  }));
  return [...conditions, ...statuses].filter((effect) => effect.count > 0);
}

const statusesHtml = (tokenId) => effectsOf(tokenId).map((effect) => `
  <span class="fl-cl-status" data-status="${effect.id}" data-token="${tokenId}">
    <b>${effect.count}</b><img src="${esc(effect.icon)}" alt="${esc(effect.name)}"></span>`).join("");

/** Подсказка значка: название, количество, описание */
function statusTip(tokenId, id) {
  const effect = effectsOf(tokenId).find((e) => e.id === id);
  if (!effect) return "";
  return `<div class="fl-card-x status"><span class="fl-card-head"><img src="${esc(effect.icon)}" alt=""><b>${esc(effect.name)}</b>
    <i>×${effect.count}</i></span><span class="fl-card-text">${esc(effect.text || "Без описания")}</span></div>`;
}

const coinButton = (c, side, editing) => `
  <button type="button" class="fl-cl-coin${c.broken ? " broken" : ""}${editing?.id === c.id ? " editing" : ""}" data-side="${side}" data-id="${c.id}" data-color="${c.color}"
    data-tooltip-text="${esc(`${coinCfg(c.color).label}: ${c.reason}${c.broken ? " (разбита, ПКМ — вернуть)" : ""}`)}"><img src="${coinCfg(c.color).icon}" alt="${esc(coinCfg(c.color).label)}"></button>`;

function renderClash(state) {
  const clash = state?.clash;
  if (!clash) {
    ui_.clash = null;
    hideTip();
    return document.querySelector(".fl-clash-win")?.remove();
  }
  if (ui_.clash?.actionId !== clash.actionId || ui_.clash.round !== state.round) ui_.clash = initClashUi(state);
  const local = ui_.clash;
  const fresh = !document.querySelector(".fl-clash-win");
  const el = panel("fl-clash-win");
  const may = clashControllers(state).some(mine);
  const off = may ? "" : "disabled";
  const open = new Set([...el.querySelectorAll("details[open]")].map((d) => `${d.closest("[data-col]").dataset.col}:${d.dataset.key}`));
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.focus : null;

  const counters = Object.entries(state.counters).filter(([, c]) => c.actionId === clash.actionId);
  const shieldSide = (targetId) => Math.max(0, clash.sides.findIndex((s) => s.tokenId === targetId));

  const sideHtml = (side, index) => {
    const attack = attackOf(side);
    // Над монетами — собственное сопротивление участника типу урона атаки противника
    const enemy = clash.sides[1 - index];
    const enemyAttack = enemy ? attackOf(enemy) : null;
    return `<div class="fl-cl-side s${index}">
      <div class="fl-cl-info">
        <div class="fl-cl-resist">${enemyAttack ? resistanceTagHtml(doc(side.tokenId)?.actor, enemyAttack.system?.damageType, nameOf(side.tokenId), enemyAttack.name) : ""}</div>
        <div class="fl-cl-name${attack ? ` t-${["pierce", "blunt"].includes(attack.system?.damageType) ? attack.system.damageType : "slash"}` : ""}" data-tooltip-text="${esc(nameOf(side.tokenId))}">${esc(attack?.name ?? "Без атаки")}</div>
        <div class="fl-cl-line">${side.coins.map((c) => coinButton(c, index, local.editing)).join("")}</div>
      </div>
      <div class="fl-cl-hex" data-attack="${index}">
        ${counters.filter(([, c]) => shieldSide(c.targetId) === index).map(([id, c]) => counterChip(id, c)).join("")}
        ${domIcon(attack ? iconOf(attack) : UNKNOWN, 96)}
      </div>
    </div>`;
  };

  const all = clash.sides.flatMap((s, side) => s.coins.map((c) => ({ c, side })));
  const shown = (id) => {
    const found = all.find((x) => x.c.id === id);
    return found ? coinButton(found.c, found.side) : "";
  };
  const canRound = clash.sides.every((s) => s.coins.some((c) => !c.broken));
  const controllers = clashControllers(state);

  const center = local.finishing
    ? `<div class="fl-cl-finish"><b>Списать свет</b>
        ${controllers.map((id) => `<label><span>${esc(nameOf(id))}</span><input type="number" min="0" data-light="${id}" data-focus="light-${id}" value="${local.light[id]}"></label>`).join("")}
        <button type="button" data-do="apply">Применить и закрыть</button>
        <button type="button" data-do="back">Назад</button></div>`
    : `<button type="button" data-do="round" ${may && canRound ? "" : "disabled"}>Раунд</button>
      <div class="fl-cl-result" data-result="drawn">Вытащена: ${shown(clash.drawn)}</div>
      <div class="fl-cl-result" data-result="broken">Разбита: ${shown(clash.suggest)}</div>
      <div class="fl-cl-damage">
        <input type="number" min="0" placeholder="Урон" data-focus="amount" value="${esc(local.amount)}" ${off}>
        <select data-focus="target" ${off} aria-label="Кому нанести урон">${controllers.map((id) => `<option value="${id}" ${id === local.target ? "selected" : ""}>${esc(nameOf(id))}</option>`).join("")}</select>
      </div>
      <button type="button" data-do="finish" ${off}>Завершить</button>
      ${game.user.isGM ? `<button type="button" class="fl-cl-abort" data-do="abort">Прервать без списания</button>` : ""}`;

  const palette = (color) => `<button type="button" class="fl-cl-coin" data-palette="${color}" ${off}
    data-tooltip-text="${esc(`${coinCfg(color).label}: ЛКМ — налево, ПКМ — направо`)}"><img src="${coinCfg(color).icon}" alt="${esc(coinCfg(color).label)}"></button>`;

  el.classList.toggle("readonly", !may);
  const wasCollapsed = el.classList.contains("collapsed");
  el.classList.toggle("collapsed", ui_.clashCollapsed);
  const before = coinSnapshot(el);
  const roll = `${clash.actionId}:${clash.draws ?? 0}`;
  const rolled = !fresh && el.dataset.draws !== roll && !!clash.drawn;
  el.dataset.draws = roll;
  // Результат прячется до вставки разметки, чтобы он не показался раньше анимации
  if (rolled && !ui_.clashCollapsed && !el.classList.contains("collapsed")) el.dataset.roll = "spin";
  // Вращение лучей продолжается с того же угла после перерисовки (период как в CSS)
  el.style.setProperty("--fl-spin", `-${Math.round(performance.now() % 30000)}ms`);
  el.innerHTML = `
    <div class="fl-cl-frame">
      <h3>Столкновение${ui_.clashCollapsed ? `: ${clash.sides.map((side) => esc(nameOf(side.tokenId))).join(" — ")}` : ""}
        <button type="button" class="fl-cl-collapse" data-collapse aria-label="${ui_.clashCollapsed ? "Развернуть" : "Свернуть"}">${ui_.clashCollapsed ? "▢" : "—"}</button></h3>
      <div class="fl-cl-grid">
        ${sideHtml(clash.sides[0], 0)}
        <div class="fl-cl-center">${center}</div>
        ${sideHtml(clash.sides[1], 1)}
        ${clash.sides.map((side, index) => `<div class="fl-cl-statuses s${index}">${statusesHtml(side.tokenId)}</div>`).join("")}
        ${clash.sides.map((side, index) => `<div class="fl-cl-triggers s${index}" data-col="${index}"><h4>Триггеры</h4>${counterTriggers(state, side.tokenId)}${triggersHtml(side.tokenId, attackOf(side))}</div>`).join("")}
      </div>
      ${local.editing ? `<input type="text" class="fl-cl-edit" data-focus="edit" maxlength="200" placeholder="Описание монеты (Enter — сохранить)" value="${esc(local.editing.draft)}">` : ""}
    </div>
    <div class="fl-cl-palette"><span>${PALETTE.map(palette).join("")}</span></div>`;

  for (const details of el.querySelectorAll("details")) {
    details.open = open.has(`${details.closest("[data-col]").dataset.col}:${details.dataset.key}`);
  }
  if (focused) el.querySelector(`[data-focus="${focused}"]`)?.focus();
  if (fresh) bindClash(el);
  else if (!wasCollapsed && !ui_.clashCollapsed) {
    animateCoins(el, before);
    if (rolled) animateDraw(el, clash.drawn, clash.suggest);
  }
}

/** Положение и состояние монет в линиях сторон до перерисовки */
function coinSnapshot(el) {
  return new Map([...el.querySelectorAll(".fl-cl-line [data-id]")].map((button) => [button.dataset.id, {
    broken: button.classList.contains("broken"),
    rect: button.getBoundingClientRect(),
    src: button.querySelector("img").getAttribute("src")
  }]));
}

/** Анимации по разнице «было — стало», поэтому их видят все, а не только нажавший */
function animateCoins(el, before) {
  const after = coinSnapshot(el);
  for (const [id, coin] of after) {
    const old = before.get(id);
    const button = el.querySelector(`.fl-cl-line [data-id="${id}"]`);
    if (!old) popIn(button, el.querySelector(`[data-palette="${button.dataset.color}"]`)?.getBoundingClientRect());
    else if (coin.broken && !old.broken) shatter(coin.src, coin.rect);
    else if (!coin.broken && old.broken) popIn(button);
  }
  for (const [id, coin] of before) if (!after.has(id)) vanish(coin.src, coin.rect);
}

function bindClash(el) {
  const coinOf = (event) => {
    const button = event.target.closest("[data-id]");
    return button ? { side: Number(button.dataset.side), id: button.dataset.id } : null;
  };
  const allowed = () => {
    const state = getCombat();
    return !!state?.clash && clashControllers(state).some(mine);
  };

  el.addEventListener("click", (event) => {
    // Свернуть окно может любой зритель, не только участник
    if (event.target.closest("[data-collapse]")) {
      ui_.clashCollapsed = !ui_.clashCollapsed;
      hideTip();
      return scheduleRender();
    }
    if (!allowed()) return;
    const color = event.target.closest("[data-palette]")?.dataset.palette;
    if (color) return send("coinAdd", { side: 0, color });
    const coin = coinOf(event);
    if (coin) return send("coinBreak", coin);
    const button = event.target.closest("[data-do]");
    if (!button || button.disabled) return;
    const local = ui_.clash;
    const state = getCombat();
    switch (button.dataset.do) {
      case "finish":
        local.finishing = true;
        for (const id of clashControllers(state)) local.light[id] = suggestedLight(state, id);
        return scheduleRender();
      case "back": local.finishing = false; return scheduleRender();
      case "apply": button.disabled = true; return send("finish", { light: local.light });
      default: return send(button.dataset.do);
    }
  });

  el.addEventListener("contextmenu", (event) => {
    if (!allowed()) return;
    const color = event.target.closest("[data-palette]")?.dataset.palette;
    if (color) return send("coinAdd", { side: 1, color });
    const shield = event.target.closest("[data-uncounter]");
    if (shield) return;
    const coin = coinOf(event);
    if (!coin) return;
    const found = getCombat().clash.sides[coin.side].coins.find((c) => c.id === coin.id);
    if (found.broken) return send("coinRestore", coin);
    ui_.clash.editing = { ...coin, draft: found.reason === "Без причины" ? "" : found.reason };
    scheduleRender();
    requestAnimationFrame(() => requestAnimationFrame(() => el.querySelector(".fl-cl-edit")?.focus()));
  });

  el.addEventListener("auxclick", (event) => {
    const coin = event.button === 1 && allowed() && coinOf(event);
    if (coin) send("coinDelete", coin);
  });

  el.addEventListener("input", (event) => {
    const local = ui_.clash;
    const target = event.target;
    if (target.dataset.light) local.light[target.dataset.light] = target.value;
    else if (target.dataset.focus === "amount") local.amount = target.value;
    else if (target.dataset.focus === "target") local.target = target.value;
    else if (target.dataset.focus === "edit") local.editing.draft = target.value;
  });

  el.addEventListener("keydown", (event) => {
    event.stopPropagation();
    const local = ui_.clash;
    const focus = event.target.dataset.focus;
    if (focus === "edit" && (event.key === "Enter" || event.key === "Escape")) {
      if (event.key === "Enter") send("coinReason", { side: local.editing.side, id: local.editing.id, reason: local.editing.draft });
      local.editing = null;
      scheduleRender();
    } else if (focus === "amount" && event.key === "Enter" && Number(local.amount) > 0 && allowed()) {
      send("damage", { tokenId: local.target, amount: local.amount });
      local.amount = "";
      event.target.value = "";
    }
  });

  el.addEventListener("pointerover", (event) => {
    const hex = event.target.closest("[data-attack]");
    const shield = event.target.closest("[data-uncounter]");
    if (shield) return showTip(shieldTip(shield.dataset.uncounter), shield.getBoundingClientRect());
    const status = event.target.closest("[data-status]");
    if (status) return showTip(statusTip(status.dataset.token, status.dataset.status), status.getBoundingClientRect());
    if (!hex) return hideTip();
    const attack = attackOf(getCombat()?.clash?.sides[Number(hex.dataset.attack)] ?? {});
    if (attack) showTip(attackTipHtml(attack, "", { brief: true }), hex.getBoundingClientRect());
  });
  el.addEventListener("pointerleave", hideTip);
}

function showTip(html, anchor) {
  hideTip();
  const tip = document.createElement("div");
  // visible обязателен: без него .fl-atk-tip прозрачна и скрыта (attacks.css)
  tip.className = "fl-atk-tip fl-cl-tip visible";
  tip.style.display = "block";
  tip.innerHTML = html;
  document.body.appendChild(tip);
  const left = anchor.right + 8 + tip.offsetWidth > window.innerWidth ? anchor.left - tip.offsetWidth - 8 : anchor.right + 8;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - tip.offsetHeight - 8))}px`;
}

const hideTip = () => document.querySelector(".fl-cl-tip")?.remove();

/* -------------------------------------------- */
/*  Перетаскивание токенов и хуки               */
/* -------------------------------------------- */

function tokenUnder(event) {
  if (event.target !== canvas?.app?.view) return null;
  const rect = canvas.app.view.getBoundingClientRect();
  const point = canvas.stage.toLocal(new PIXI.Point(
    (event.clientX - rect.left) * (canvas.app.screen.width / rect.width),
    (event.clientY - rect.top) * (canvas.app.screen.height / rect.height)
  ));
  return canvas.tokens.placeables.find((t) => t.visible && t.bounds.contains(point.x, point.y)) ?? null;
}

export function registerCombatWindows() {
  window.addEventListener("pointerdown", (event) => {
    const token = event.button === 0 && game.user.isGM && getCombat()?.phase === "setup" ? tokenUnder(event) : null;
    ui_.dragged = token ? { token, x: event.clientX, y: event.clientY } : null;
  }, { capture: true });

  window.addEventListener("pointerup", (event) => {
    const drag = ui_.dragged;
    ui_.dragged = null;
    if (!drag || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 8) return;
    if (!document.elementFromPoint(event.clientX, event.clientY)?.closest(".fl-combat")) return;
    // Токен остаётся на месте: перемещение по сцене отменяется
    drag.token.mouseInteractionManager?.cancel(event);
    const group = canvas.tokens.controlled.includes(drag.token) ? canvas.tokens.controlled : [drag.token];
    send("add", { tokenIds: group.map((t) => t.id) });
  }, { capture: true });

  for (const hook of ["updateScene", "createToken", "updateToken", "deleteToken", "updateActor", "createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, () => scheduleRender());
  }
  Hooks.on("canvasReady", () => {
    ui_.seen = null;
    scheduleRender();
  });
}
