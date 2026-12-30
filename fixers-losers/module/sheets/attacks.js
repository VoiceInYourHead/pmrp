/**
 * Общий блок «Атаки» для листов персонажа и НПС (и значок противодействия на листе персонажа).
 *
 *   - значок атаки в рамке по типу урона, сверху ромбы цены в Свете, слева урон и тип, справа монеты;
 *   - ромбы и урон: ЛКМ +1, ПКМ −1; тип урона: ЛКМ — следующий, ПКМ — предыдущий;
 *   - наведение на значок показывает карточку, клик закрепляет её, двойной клик открывает окно предмета;
 *   - значок можно перетащить в корзину, чтобы удалить.
 */

import { equipmentCardHtml } from "./equipment.js";
import { postTriggerToChat, editDialog, confirmDelete, newTrigger, addTriggersToItem } from "./triggers.js";

/** Картинка по умолчанию у новых предметов в Foundry — считаем, что картинки нет */
export const DEFAULT_ITEM_IMG = "icons/svg/item-bag.svg";

const ASSETS = "systems/fixers-losers/assets/ui_icons";
const DAMAGE_TYPES = ["slash", "pierce", "blunt"];
/** Рамка значка по типу урона: рубящий — красная, колющий — синяя, дробящий — жёлтая */
const FRAMES = { slash: "Wrath2", pierce: "Pride2", blunt: "Sloth2" };
/** Три фиксированные иконки противодействия (свою картинку выбрать нельзя) */
const COUNTER_ICONS = { dodge: "Evade", block: "Guard", lunge: "Counter" };
const DRAG_TYPE = "application/x-fl-node";

export const frameOf = (type) => `${ASSETS}/attacks/${FRAMES[type] ?? FRAMES.slash}.png`;
export const counterFrame = `${ASSETS}/attacks/Def1.png`;
export const counterIconOf = (type) => `${ASSETS}/${COUNTER_ICONS[type] ?? COUNTER_ICONS.dodge}.png`;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[c]));
const multiline = (value) => esc(value).replace(/\n/g, "<br>");

/** Список цветов коинов атаки (каждый цвет повторяется столько раз, сколько коинов) */
export function buildCoins(coins) {
  return groupCoins(coins).flatMap(({ color, count }) => Array(count).fill(color));
}

/** Монеты атаки, сгруппированные по цветам: [{ color, count }] */
function groupCoins(coins) {
  return Object.keys(CONFIG.FIXERSLOSERS.coinColors)
    .map((color) => ({ color, count: Math.max(0, Math.floor(Number(coins?.[color]) || 0)) }))
    .filter((entry) => entry.count > 0);
}

/** Цена атаки в Свете: расчётная, пока её не задали вручную */
function costOf(system) {
  const value = system?.autoCalculateCost !== false ? system?.calculatedCost ?? system?.light : system?.light;
  return Math.max(0, Math.floor(Number(value) || 0));
}

const typeOf = (system) => DAMAGE_TYPES.includes(system?.damageType) ? system.damageType : "slash";

/** Подготовить context.attackViews для шаблона parts/attacks.html */
export function prepareAttacks(sheet, context) {
  const cfg = CONFIG.FIXERSLOSERS;
  context.attackViews = (context.attacks ?? []).map((attack) => {
    // Расчётная цена есть только у документа, а не у его сырых данных
    const system = sheet.actor.items.get(attack._id)?.system ?? attack.system ?? {};
    const type = typeOf(system);
    const cost = costOf(system);
    return {
      id: attack._id,
      name: attack.name,
      img: attack.img && attack.img !== DEFAULT_ITEM_IMG ? attack.img : "",
      frame: frameOf(type),
      // При нулевой цене остаётся один пустой ромб
      pips: cost > 0 ? Array(cost).fill(true) : [false],
      cost,
      damage: system.damage ?? 0,
      typeLabel: cfg.damageTypes[type],
      typeIcon: cfg.uiIcon(type),
      coins: groupCoins(system.coins)
    };
  });
}

/* -------------------------------------------- */
/*  Карточка при наведении                      */
/* -------------------------------------------- */

/** Задержки появления и исчезновения карточки при наведении; FADE_MS совпадает с transition в CSS */
const SHOW_DELAY = 350;
const HIDE_DELAY = 200;
const FADE_MS = 180;

/** busy — поверх карточки открыто окно триггера */
const tip = { el: null, sheet: null, id: null, pinned: false, timer: null, openTimer: null, busy: false };

/** Убрать карточку: плавно или (при перерисовке и замене) сразу */
function hideTip({ instant = false } = {}) {
  clearTimeout(tip.timer);
  clearTimeout(tip.openTimer);
  const el = tip.el;
  if (el && !instant) {
    el.classList.remove("visible");
    el.style.pointerEvents = "none";
    setTimeout(() => el.remove(), FADE_MS);
  } else el?.remove();
  Object.assign(tip, { el: null, sheet: null, id: null, pinned: false, timer: null, openTimer: null, busy: false });
}

const scheduleHide = () => {
  clearTimeout(tip.openTimer);
  if (tip.pinned || tip.busy) return;
  clearTimeout(tip.timer);
  tip.timer = setTimeout(hideTip, HIDE_DELAY);
};

/** Показать карточку, если курсор задержался на значке */
function scheduleShow(sheet, node) {
  clearTimeout(tip.openTimer);
  if (tip.pinned) return;
  if (tip.sheet === sheet && tip.id === node.dataset.itemId) return clearTimeout(tip.timer);
  tip.openTimer = setTimeout(() => node.isConnected && showTip(sheet, node, false), SHOW_DELAY);
}

function triggersHtml(item) {
  return (item.system?.triggers ?? []).map((trigger, index) => `
    <div class="fl-tip-trigger">
      <div class="fl-tip-trname"><b>${esc(trigger.name || "Триггер")}</b><span>${Math.max(0, Number(trigger.cost) || 0)} п.</span>
        <button type="button" data-chat-trigger="${index}" title="Триггер в чат"><i class="fas fa-comment-alt"></i></button>
        <button type="button" class="fl-tip-edit" data-edit-trigger="${index}" title="Редактировать триггер"><i class="fas fa-pen"></i></button>
        <button type="button" class="fl-tip-edit danger" data-delete-trigger="${index}" title="Удалить триггер"><i class="fas fa-trash"></i></button></div>
      ${trigger.condition ? `<p><em>Условие:</em> ${multiline(trigger.condition)}</p>` : ""}
      ${trigger.effect ? `<p><em>Эффект:</em> ${multiline(trigger.effect)}</p>` : ""}
    </div>`).join("");
}

const footer = `<div class="fl-tip-footer">
  <button type="button" data-chat-item><i class="fas fa-comment-alt"></i> В чат</button>
  <button type="button" class="fl-tip-edit" data-add-trigger><i class="fas fa-plus"></i> Добавить триггер</button>
</div>`;

export function attackCardHtml(item, { hint = "" } = {}) {
  const cfg = CONFIG.FIXERSLOSERS;
  const system = item.system ?? {};
  const type = typeOf(system);
  const img = item.img && item.img !== DEFAULT_ITEM_IMG ? item.img : `${ASSETS}/SkillAttack.png`;
  const coins = groupCoins(system.coins)
    .map(({ color, count }) => `<div class="fl-tip-coin">${cfg.coinImg(color)}<b>×${count}</b></div>`).join("");
  const description = String(system.description ?? "").trim();

  return `
    <div class="fl-atkcard-back"></div>
    <div class="fl-atkcard-frame"></div>
    <img class="fl-atkcard-art" src="${esc(img)}" alt="">
    <div class="fl-atkcard-damage" data-adjust="damage" title="Урон. ЛКМ +1, ПКМ −1"><b>${esc(system.damage ?? 0)}</b>${cfg.uiIcon("healthDamage")}</div>
    <div class="fl-atkcard-name">${esc(item.name)}</div>
    <div class="fl-atkcard-coins">${coins}</div>
    <div class="fl-atkcard-light" data-adjust="cost" title="Цена в Свете. ЛКМ +1, ПКМ −1">${cfg.uiIcon("light")}<b>${costOf(system)}</b></div>
    <div class="fl-atkcard-type" data-adjust="type" title="${cfg.damageTypes[type]}. ЛКМ — следующий тип, ПКМ — предыдущий">${cfg.uiIcon(type)}</div>
    <div class="fl-atkcard-title">Триггеры</div>
    <div class="fl-atkcard-triggers">
      ${description ? `<p class="fl-tip-desc">${multiline(description)}</p>` : ""}
      ${triggersHtml(item)}
      ${footer}
      ${hint ? `<p class="fl-tip-hint">${esc(hint)}</p>` : ""}
    </div>`;
}

function counterCardHtml(item) {
  const type = item.system?.counterType;
  const description = String(item.system?.description ?? "").trim();
  return `
    <img class="fl-note-frame" src="${ASSETS}/danteNote_2.png" alt="">
    <div class="fl-note-icon">
      <i class="fl-note-hex"></i>
      <img class="fl-note-flare" src="${ASSETS}/FX_T_RPG_Cp10_EndRensFlare3.png" alt="">
      <img class="fl-note-symbol" src="${counterIconOf(type)}" alt="${esc(CONFIG.FIXERSLOSERS.counterTypes[type] ?? "")}">
    </div>
    <div class="fl-note-column">
      <div class="fl-note-name">${esc(item.name)}</div>
      <div class="fl-note-text">${description ? `<p class="fl-tip-desc">${multiline(description)}</p>` : ""}</div>
      <div class="fl-note-buttons">
        <button type="button" class="fl-note-open" data-open-triggers><i class="fas fa-bolt"></i> Триггеры (${(item.system?.triggers ?? []).length})</button>
        <button type="button" data-chat-item><i class="fas fa-comment-alt"></i> В чат</button>
      </div>
    </div>`;
}

/* -------------------------------------------- */
/*  Окно триггеров противодействия              */
/* -------------------------------------------- */

const win = { el: null, sheet: null, itemId: null };

function closeTriggerWindow() {
  win.el?.remove();
  Object.assign(win, { el: null, sheet: null, itemId: null });
}

/** Заполнить окно заново по текущим данным предмета (прокрутка сохраняется) */
function fillTriggerWindow() {
  const item = win.sheet?.actor.items.get(win.itemId);
  if (!item) return closeTriggerWindow();
  const triggers = item.system.triggers ?? [];
  const total = triggers.reduce((sum, trigger) => sum + Math.max(0, Number(trigger.cost) || 0), 0);
  const scroll = win.el.querySelector(".fl-trigwin-body")?.scrollTop ?? 0;
  win.el.innerHTML = `
    <img class="fl-trigwin-frame" src="${ASSETS}/danteNote_Icon_NEW_white.png" alt="">
    <div class="fl-trigwin-body">
      ${triggers.length ? triggersHtml(item) : `<p class="fl-tip-desc">Триггеров пока нет.</p>`}
      <button type="button" class="fl-tip-edit" data-add-trigger><i class="fas fa-plus"></i> Добавить триггер</button>
    </div>
    <div class="fl-trigwin-total" title="Общая стоимость всех триггеров">${total}</div>
    <button type="button" class="fl-trigwin-close" title="Закрыть"><i class="fas fa-times"></i></button>`;
  win.el.querySelector(".fl-trigwin-body").scrollTop = scroll;
}

function openTriggerWindow(sheet, item, anchor) {
  closeTriggerWindow();
  const el = document.createElement("div");
  el.className = `fl-trigwin${sheet.isEditable ? " editable" : ""}`;
  document.body.appendChild(el);
  Object.assign(win, { el, sheet, itemId: item.id });
  fillTriggerWindow();

  // Рядом с карточкой: справа, а если не помещается — слева
  const w = el.offsetWidth;
  let x = anchor.right + 8;
  if (x + w > window.innerWidth) x = anchor.left - w - 8;
  el.style.left = `${Math.max(8, Math.round(x))}px`;
  el.style.top = `${Math.round(Math.max(8, Math.min(anchor.top - 80, window.innerHeight - el.offsetHeight - 8)))}px`;

  el.addEventListener("click", (event) => {
    if (event.target.closest(".fl-trigwin-close")) return closeTriggerWindow();
    const button = event.target.closest("button");
    const current = sheet.actor.items.get(item.id);
    if (button && current) onTriggerButton(button, sheet, current, el);
  });

  // Окно можно перетаскивать за рамку
  el.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".fl-trigwin-frame")) return;
    event.preventDefault();
    const dx = event.clientX - el.offsetLeft;
    const dy = event.clientY - el.offsetTop;
    const move = (e) => {
      el.style.left = `${e.clientX - dx}px`;
      el.style.top = `${e.clientY - dy}px`;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

globalThis.Hooks?.on("updateItem", (item) => {
  if (win.el && item.id === win.itemId && item.parent === win.sheet.actor) fillTriggerWindow();
});
globalThis.Hooks?.on("deleteItem", (item) => {
  if (win.el && item.id === win.itemId && item.parent === win.sheet.actor) closeTriggerWindow();
});

function showTip(sheet, node, pinned, { instant = false } = {}) {
  const item = sheet.actor.items.get(node.dataset.itemId);
  if (!item) return hideTip();
  // Та же карточка уже на экране (её закрепляют или открепляют) — не мигаем
  const same = tip.el && tip.sheet === sheet && tip.id === item.id;
  hideTip({ instant: instant || same });

  const el = document.createElement("div");
  const counter = item.type === "counter";
  const gear = item.type === "equipment";
  el.className = `fl-tip ${gear ? "fl-tip-gear" : counter ? "fl-tip-counter" : "fl-tip-attack"}${pinned ? " pinned" : ""}${sheet.isEditable ? " editable" : ""}`;
  el.innerHTML = gear ? equipmentCardHtml(item, triggersHtml(item), sheet.isEditable) : counter ? counterCardHtml(item) : attackCardHtml(item);
  document.body.appendChild(el);
  Object.assign(tip, { el, sheet, id: item.id, pinned });

  // Атаки — справа от значка, противодействие — слева; если не помещается, с другой стороны
  const anchor = (node.querySelector(".fl-node-icon") ?? node).getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const right = anchor.right - 12;
  const left = anchor.left - w + 12;
  let x = counter ? (left >= 8 ? left : right) : (right + w <= window.innerWidth - 8 ? right : left);
  x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  const y = Math.max(8, Math.min(anchor.top, window.innerHeight - h - 8));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  if (instant || same) el.style.transition = "none";
  else void el.offsetWidth; // чтобы браузер заметил начальную прозрачность
  el.classList.add("visible");
  if (instant || same) requestAnimationFrame(() => { el.style.transition = ""; });

  el.addEventListener("mouseenter", () => clearTimeout(tip.timer));
  el.addEventListener("mouseleave", scheduleHide);
  el.addEventListener("click", (event) => onCardClick(event, sheet, item));
  el.addEventListener("contextmenu", (event) => onCardClick(event, sheet, item));
}

/** Закрепить карточку: после правки лист перерисуется, и карточка должна остаться */
function pin() {
  tip.pinned = true;
  clearTimeout(tip.timer);
  tip.el?.classList.add("pinned");
}

/**
 * Открыть диалог из карточки или окна триггеров. Они остаются на экране: опускаются на уровень листа,
 * чтобы диалог оказался над ними, а сам диалог открывается рядом.
 */
async function withDialog(sheet, source, open) {
  const rect = source.getBoundingClientRect();
  const width = 480;
  let left = rect.right + 8;
  if (left + width > window.innerWidth) left = rect.left - width - 8;
  const position = { left: Math.max(8, left), top: Math.max(8, rect.top + 60) };

  tip.busy = true;
  const z = sheet.element?.[0]?.style.zIndex || "100";
  for (const el of [tip.el, win.el]) if (el) el.style.zIndex = z;
  try {
    return await open(position);
  } finally {
    tip.busy = false;
    for (const el of [tip.el, win.el]) if (el) el.style.zIndex = "";
  }
}

async function onCardClick(event, sheet, item) {
  const left = event.type === "click";
  const adjustable = event.target.closest("[data-adjust]");
  if (adjustable) {
    event.preventDefault();
    event.stopPropagation();
    if (!sheet.isEditable) return;
    pin();
    return adjust(item, adjustable.dataset.adjust, left ? 1 : -1);
  }
  const title = left && event.target.closest(".fl-atkcard-name, .fl-note-name");
  if (title) {
    if (!sheet.isEditable) return;
    pin();
    return renameInPlace(title, item);
  }
  const button = left && event.target.closest("button");
  if (!button) return;
  if ("useItem" in button.dataset) return item.use();
  if ("deleteItem" in button.dataset) {
    pin();
    const confirmed = await Dialog.confirm({ title: "Удалить предмет?", content: `<p>Удалить <strong>${esc(item.name)}</strong>?</p>`, defaultYes: false });
    if (!confirmed) return;
    hideTip();
    return item.delete();
  }
  if ("openTriggers" in button.dataset) {
    pin();
    return openTriggerWindow(sheet, item, tip.el.getBoundingClientRect());
  }
  return onTriggerButton(button, sheet, item, tip.el);
}

/** Кнопки «в чат», «редактировать», «удалить», «добавить» */
async function onTriggerButton(button, sheet, item, source) {
  if ("chatItem" in button.dataset) return item.outputToChat();
  const { chatTrigger, editTrigger, deleteTrigger } = button.dataset;
  const list = foundry.utils.deepClone(item.system.triggers ?? []);
  if (chatTrigger !== undefined) {
    const trigger = list[Number(chatTrigger)];
    if (trigger) await postTriggerToChat(trigger, item);
    return;
  }

  if (!sheet.isEditable) return;
  if (editTrigger !== undefined) {
    const index = Number(editTrigger);
    if (!list[index]) return;
    const result = await withDialog(sheet, source, (position) => editDialog(list[index], position));
    if (!result) return;
    list[index] = { ...list[index], ...result };
    await item.update({ "system.triggers": list });
  } else if (deleteTrigger !== undefined) {
    const index = Number(deleteTrigger);
    if (!list[index]) return;
    if (!(await withDialog(sheet, source, (position) => confirmDelete(list[index].name, position)))) return;
    list.splice(index, 1);
    await item.update({ "system.triggers": list });
  } else if ("addTrigger" in button.dataset) {
    const result = await withDialog(sheet, source, (position) => editDialog(newTrigger(), position));
    if (result) await addTriggersToItem(item, [newTrigger(result)]);
  }
}

// Клик мимо и Escape снимают закрепление
document.addEventListener("pointerdown", (event) => {
  if (!tip.el || tip.busy || tip.el.contains(event.target) || event.target.closest?.(".fl-node-icon, .fl-trigwin, .fl-inv-item, .dialog")) return;
  hideTip();
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || tip.busy || !(win.el || tip.pinned) || event.target.classList?.contains("fl-rename")) return;
  event.preventDefault();
  event.stopPropagation();
  // Сначала закрывается окно триггеров, затем карточка
  if (win.el) closeTriggerWindow();
  else hideTip();
}, true);
globalThis.Hooks?.on("closeActorSheet", (sheet) => {
  if (tip.sheet === sheet) hideTip();
  if (win.sheet === sheet) closeTriggerWindow();
});

/* -------------------------------------------- */
/*  Правка прямо на значке и удаление           */
/* -------------------------------------------- */

async function adjust(item, what, step) {
  const system = item.system;
  if (what === "cost") {
    const current = costOf(system);
    const next = Math.max(0, current + step);
    // Ручная правка отключает автоматический расчёт цены у этой атаки
    if (next !== current) await item.update({ "system.light": next, "system.autoCalculateCost": false });
  } else if (what === "damage") {
    const current = Math.max(0, Number(system.damage) || 0);
    const next = Math.max(0, current + step);
    if (next !== current) await item.update({ "system.damage": next });
  } else if (what === "type") {
    const index = DAMAGE_TYPES.indexOf(typeOf(system));
    await item.update({ "system.damageType": DAMAGE_TYPES[(index + step + 3) % 3] });
  }
}

async function deleteByTrash(sheet, id) {
  const item = sheet.actor.items.get(id);
  if (!item) return;
  // Последнее противодействие удалить нельзя (лишние, оставшиеся от старой версии, — можно)
  if (item.type === "counter" && sheet.actor.items.filter((i) => i.type === "counter").length <= 1) {
    return ui.notifications.warn("Противодействие удалить нельзя.");
  }
  const confirmed = await Dialog.confirm({
    title: "Удалить?",
    content: `<p>Удалить <strong>${esc(item.name)}</strong>?</p>`,
    defaultYes: false
  });
  if (confirmed) await item.delete();
}

/** Переименовать прямо на месте: Enter или клик мимо сохраняет, Escape отменяет */
function renameInPlace(element, item) {
  if (!element || !item || element.querySelector("input")) return;
  const shown = element.textContent;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "fl-rename";
  input.value = item.name;
  element.textContent = "";
  element.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    element.textContent = save && name ? name : shown;
    if (save && name && name !== item.name) await item.update({ name });
  };
  input.addEventListener("blur", () => finish(true));
  // Лист не должен принимать это поле за часть своей формы
  input.addEventListener("change", (event) => event.stopPropagation());
  input.addEventListener("click", (event) => event.stopPropagation());
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === "Enter");
  });
}

/* -------------------------------------------- */
/*  Обработчики                                 */
/* -------------------------------------------- */

/** Предметы снаряжения ведут себя как значки атак: наведение, клик — закрепить, двойной клик — редактирование */
export function activateItemCards(sheet, elements) {
  elements
    .on("mouseenter", (event) => scheduleShow(sheet, event.currentTarget))
    .on("mouseleave", scheduleHide)
    .on("click", (event) => {
      event.stopPropagation();
      if (event.originalEvent.detail > 1) return;
      const node = event.currentTarget;
      const unpin = tip.pinned && tip.id === node.dataset.itemId;
      showTip(sheet, node, !unpin);
    })
    .on("dblclick", (event) => {
      event.stopPropagation();
      const item = sheet.actor.items.get(event.currentTarget.dataset.itemId);
      hideTip();
      item?.sheet.render(true);
    })
    .on("dragstart", () => hideTip());
}

/** Вызывается при каждой отрисовке листа, в том числе в режиме просмотра */
export function activateAttackListeners(sheet, html) {
  const root = html[0];
  if (!root) return;
  const nodeOf = (element) => element.closest(".fl-node");

  html.find(".fl-node-icon")
    .on("mouseenter", (event) => {
      scheduleShow(sheet, nodeOf(event.currentTarget));
    })
    .on("mouseleave", scheduleHide)
    .on("click", (event) => {
      // Второй клик двойного нажатия обрабатывает dblclick
      if (event.originalEvent.detail > 1) return;
      const node = nodeOf(event.currentTarget);
      const unpin = tip.pinned && tip.id === node.dataset.itemId;
      showTip(sheet, node, !unpin);
    })
    .on("dblclick", (event) => {
      const item = sheet.actor.items.get(nodeOf(event.currentTarget).dataset.itemId);
      hideTip();
      item?.sheet.render(true);
    })
    .on("dragstart", (event) => {
      const item = sheet.actor.items.get(nodeOf(event.currentTarget).dataset.itemId);
      if (!item) return;
      hideTip();
      const transfer = event.originalEvent.dataTransfer;
      transfer.setData("text/plain", JSON.stringify(item.toDragData()));
      transfer.setData(DRAG_TYPE, item.id);
      event.stopPropagation();
    });

  html.find(".sheet-tabs .item").on("click", () => hideTip());

  // Перерисовка не должна сбрасывать закреплённую карточку
  if (tip.sheet === sheet) {
    const node = tip.pinned && root.querySelector(`.fl-node[data-item-id="${tip.id}"], .fl-inv-item[data-item-id="${tip.id}"]`);
    // Лист ещё не вставлен в окно — ждём кадр, чтобы узнать положение значка
    if (node) {
      // Прокрутка триггеров тоже сохраняется
      const scroll = tip.el.querySelector(".fl-atkcard-triggers, .fl-note-text")?.scrollTop ?? 0;
      requestAnimationFrame(() => {
        if (!node.isConnected) return;
        showTip(sheet, node, true, { instant: true });
        const body = tip.el?.querySelector(".fl-atkcard-triggers, .fl-note-text");
        if (body) body.scrollTop = scroll;
      });
    }
    else hideTip({ instant: true });
  }

  if (!sheet.isEditable) return;

  html.find(".fl-node-name")
    .addClass("fl-renamable")
    .attr("title", "Клик — переименовать")
    .on("click", (event) => {
      const item = sheet.actor.items.get(nodeOf(event.currentTarget).dataset.itemId);
      renameInPlace(event.currentTarget, item);
    });

  html.find("[data-adjust]").on("click contextmenu", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = sheet.actor.items.get(nodeOf(event.currentTarget).dataset.itemId);
    if (item) await adjust(item, event.currentTarget.dataset.adjust, event.type === "click" ? 1 : -1);
  });

  html.find(".fl-trash")
    .on("dragover", (event) => {
      event.preventDefault();
      event.currentTarget.classList.add("drag-over");
    })
    .on("dragleave", (event) => event.currentTarget.classList.remove("drag-over"))
    .on("drop", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.classList.remove("drag-over");
      const id = event.originalEvent.dataTransfer.getData(DRAG_TYPE);
      if (id) await deleteByTrash(sheet, id);
    });
}
