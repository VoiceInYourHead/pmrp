/**
 * Окно проверки и две кнопки на панели управления сценой.
 *
 * Окно своё у каждого пользователя (состояние нигде не синхронизируется):
 *  - клик по монете в палитре добавляет её в пул;
 *  - ЛКМ по монете в пуле убирает её;
 *  - ПКМ по монете в пуле редактирует описание (видно в подсказке, логах и чате);
 *  - «Вытащить монету» выводит в чат состав пула, причины и результат; пул при этом не меняется;
 *  - повторное нажатие на кнопку панели закрывает окно и сбрасывает проверку.
 */

import { vanish } from "./coin-fx.js";
import { toggleCombat, markButton as markCombatButton } from "../combat/windows.js";

const COIN_TOOL = "flCoinCheck";
const SECOND_TOOL = "flSecondAction";
const NO_REASON = "Без причины";
/** Порядок монет в палитре */
const PALETTE = ["green", "red", "blue", "yellow", "black", "white", "lightblue", "orange"];
const FLIGHT_MS = 280;

const esc = (value) => foundry.utils.escapeHTML(String(value ?? ""));
const config = (color) => CONFIG.FIXERSLOSERS.coinColors[color];

/** Открытое окно: { el, pool, editing, flying } или null */
let current = null;

const coin = (color, reason, base = false) => ({ id: foundry.utils.randomID(8), color, reason, base });

/** Персонаж, от имени которого идёт проверка: выделенный свой токен, иначе персонаж пользователя */
function checkActor() {
  const controlled = canvas.tokens?.controlled.find((t) => t.actor?.isOwner);
  return controlled?.actor ?? game.user.character ?? null;
}

/* -------------------------------------------- */
/*  Разметка                                    */
/* -------------------------------------------- */

function render() {
  if (!current) return;
  const { el, pool, editing, flying } = current;
  const hidden = (flag) => (flag ? ' style="visibility:hidden"' : "");

  const poolHtml = pool.map((c) =>
    `<button type="button" class="fl-cc-coin${editing?.id === c.id ? " editing" : ""}" data-id="${c.id}"`
    + ` data-tooltip-text="${esc(`${config(c.color).label}: ${c.reason}`)}" aria-label="${esc(config(c.color).label)}"${hidden(flying.has(c.id))}>`
    + `<img src="${config(c.color).icon}" alt=""></button>`
  ).join("");

  const logHtml = pool.filter((c) => !c.base).map((c) =>
    `<li${hidden(flying.has(c.id))}><img src="${config(c.color).icon}" alt="${esc(config(c.color).label)}"><span>${esc(c.reason)}</span></li>`
  ).join("");

  const flyingColors = new Set(pool.filter((c) => flying.has(c.id)).map((c) => c.color));
  const paletteHtml = PALETTE.map((color) =>
    `<button type="button" class="fl-cc-coin" data-color="${color}" data-tooltip-text="${esc(config(color).label)}"`
    + ` aria-label="Добавить: ${esc(config(color).label)}">`
    + `<img src="${config(color).icon}" alt=""${hidden(flyingColors.has(color))}></button>`
  ).join("");

  const scroll = el.querySelector(".fl-cc-log")?.scrollTop;

  el.innerHTML = `
    <div class="fl-cc-frame">
      <div class="fl-cc-pool">${poolHtml}</div>
      ${editing ? `<input type="text" class="fl-cc-edit" maxlength="200" placeholder="Описание монеты (Enter — сохранить)">` : ""}
      <h4>Логи добавления</h4>
      <ul class="fl-cc-log">${logHtml}</ul>
      <button type="button" class="fl-cc-draw"${pool.length ? "" : " disabled"}>Вытащить монету</button>
    </div>
    <div class="fl-cc-palette">${paletteHtml}</div>`;

  const log = el.querySelector(".fl-cc-log");
  if (scroll !== undefined) log.scrollTop = scroll;

  const input = el.querySelector(".fl-cc-edit");
  if (input) {
    input.value = editing.draft;
    input.focus();
  }
}

/** Ставит окно справа от панели инструментов, на уровне кнопки монеты */
function place() {
  if (!current) return;
  const button = document.querySelector(`[data-tool="${COIN_TOOL}"]`);
  if (!button) return; // Выбран другой слой сцены: окно остаётся на месте
  const rect = button.getBoundingClientRect();
  const { el } = current;
  el.style.left = `${Math.round(rect.right + 8)}px`;
  el.style.top = `${Math.round(Math.max(8, Math.min(rect.top - 16, window.innerHeight - el.offsetHeight - 8)))}px`;
}

/* -------------------------------------------- */
/*  Действия                                    */
/* -------------------------------------------- */

/** Монета «перелетает» из палитры в пул */
function addCoin(color, source) {
  const state = current;
  const from = source.getBoundingClientRect();
  const added = coin(color, NO_REASON);
  state.pool.push(added);

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reducedMotion) state.flying.add(added.id);
  render();

  const log = state.el.querySelector(".fl-cc-log");
  log.scrollTop = log.scrollHeight;
  if (reducedMotion) return;

  const to = state.el.querySelector(`.fl-cc-pool [data-id="${added.id}"]`).getBoundingClientRect();
  const ghost = document.createElement("img");
  ghost.src = config(color).icon;
  ghost.className = "fl-cc-ghost";
  Object.assign(ghost.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.appendChild(ghost);

  const land = () => {
    ghost.remove();
    state.flying.delete(added.id);
    if (current === state) render();
  };
  ghost.animate(
    [{ transform: "translate(0, 0)" }, { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px)` }],
    { duration: FLIGHT_MS, easing: "ease-in-out", fill: "forwards" }
  ).finished.then(land, land);
}

function removeCoin(id) {
  const button = current.el.querySelector(`.fl-cc-pool [data-id="${id}"]`);
  if (button) vanish(button.querySelector("img").getAttribute("src"), button.getBoundingClientRect());
  current.pool = current.pool.filter((c) => c.id !== id);
  if (current.editing?.id === id) current.editing = null;
  game.tooltip.deactivate();
  render();
}

function startEdit(id) {
  const target = current.pool.find((c) => c.id === id);
  if (!target) return;
  current.editing = { id, draft: target.reason === NO_REASON ? "" : target.reason };
  game.tooltip.deactivate();
  render();
}

function finishEdit(save) {
  const editing = current?.editing;
  if (!editing) return;
  const target = current.pool.find((c) => c.id === editing.id);
  if (save && target) target.reason = editing.draft.trim() || NO_REASON;
  current.editing = null;
  render();
}

/** Вытащить монету: сухая выжимка в чат. Пул не меняется — его редактируют сами игроки. */
async function drawCoin() {
  if (current.editing) finishEdit(true);
  const pool = current.pool.map((c) => ({ ...c }));
  if (!pool.length) return;

  const drawn = pool[Math.floor(Math.random() * pool.length)];
  const actor = checkActor();
  const img = (color) => CONFIG.FIXERSLOSERS.coinImg(color);

  // Оранжевая монета: −1 рвение и −1 к его лимиту
  let note = "";
  if (drawn.color === "orange") {
    const applied = await actor?.breakZealCoin(1);
    note = applied ? "−1 рвение, лимит рвения снижен на 1" : "Рвение не списано: не выбран персонаж";
  }

  const rows = pool.map((c) => `<li>${img(c.color)} <span>${esc(c.reason)}</span></li>`).join("");
  const content = `<div class="fixers-losers-chat fl-cc-chat">
    <h4>Монеты в пуле</h4>
    <ul>${rows}</ul>
    <p class="fl-cc-result"><strong>Вытащена:</strong> ${img(drawn.color)} ${esc(config(drawn.color).label)} — ${esc(drawn.reason)}</p>
    ${note ? `<p><em>${note}</em></p>` : ""}
  </div>`;

  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content });
  if (actor) CONFIG.FIXERSLOSERS.announce?.(actor, "Проверка");
}

/* -------------------------------------------- */
/*  Открытие и закрытие                         */
/* -------------------------------------------- */

function open() {
  const el = document.createElement("aside");
  el.className = "fl-coin-check";
  for (const type of ["wheel", "pointerdown", "mousedown", "dblclick"]) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }

  el.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.color) addCoin(button.dataset.color, button);
    else if (button.dataset.id) removeCoin(button.dataset.id);
    else if (button.classList.contains("fl-cc-draw")) drawCoin();
  });
  el.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const id = event.target.closest("[data-id]")?.dataset.id;
    if (id) startEdit(id);
  });
  el.addEventListener("input", (event) => {
    if (current?.editing) current.editing.draft = event.target.value;
  });
  el.addEventListener("keydown", (event) => {
    if (!event.target.matches(".fl-cc-edit")) return;
    event.stopPropagation();
    if (event.key === "Enter") finishEdit(true);
    else if (event.key === "Escape") finishEdit(false);
  });

  document.body.appendChild(el);
  current = {
    el,
    pool: [coin("green", "Базовая монета игрока", true), coin("red", "Базовая монета мастера", true)],
    editing: null,
    flying: new Set()
  };
  render();
  place();
}

/** Закрыть окно и сбросить проверку */
function close() {
  current?.el.remove();
  current = null;
  game.tooltip.deactivate();
}

function markButton() {
  document.querySelector(`[data-tool="${COIN_TOOL}"]`)?.classList.toggle("fl-open", !!current);
}

function toggle() {
  if (current) close();
  else open();
  markButton();
  game.tooltip.deactivate(); // подсказка кнопки не должна закрывать пул
}

/* -------------------------------------------- */
/*  Хуки                                        */
/* -------------------------------------------- */

export function registerCoinCheckHooks() {
  Hooks.on("getSceneControlButtons", (controls) => {
    const tools = controls.tokens?.tools;
    if (!tools) return;
    const order = Object.keys(tools).length;
    tools[COIN_TOOL] = {
      name: COIN_TOOL,
      title: "Проверка",
      icon: "fl-tool-coin",
      order,
      button: true,
      visible: true,
      onChange: () => toggle()
    };
    // Вторая кнопка — бой
    tools[SECOND_TOOL] = {
      name: SECOND_TOOL,
      title: "Бой",
      icon: "fl-tool-arrows",
      order: order + 1,
      button: true,
      visible: true,
      onChange: () => toggleCombat()
    };
  });

  Hooks.on("renderSceneControls", () => {
    markButton();
    markCombatButton();
    place();
  });
  window.addEventListener("resize", () => place());
}
