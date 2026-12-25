/**
 * Стрелки действий токена.
 *
 * Над токеном выше света показывается ряд слотов действий. ЛКМ по слоту — к курсору тянется пунктирная
 * стрелка, ЛКМ по другому токену закрепляет её. Повторный ЛКМ по слоту снимает стрелку, Alt+ЛКМ разбивает
 * и восстанавливает слот, СКМ добавляет слот, Alt+СКМ убирает. Прицеливание отменяется ПКМ или Esc.
 *
 * Слоты хранятся во флаге токена: [{ id, target, attackId, broken }]. В бою стрелка — это заявка действия
 * выбранной на токене атакой; правила заявки и столкновения стрелок см. в combat/.
 */

import {
  canView, actionSlotsLayout, registerActionBridge, syncHud, clientToWorld, getView
} from "./token-hud.js";
import { getChosenAttack, iconOf, registerSlotDrop } from "./token-attacks.js";
import { openAttackPicker } from "./combat/picker.js";
import { getCombat, currentEntry, arrowPairs } from "./combat/state.js";
import { compareRank } from "./combat/logic.js";

const ASSET_PATH = "systems/fixers-losers/assets";
const OVERLAY = `${ASSET_PATH}/ui_icons/SkillAttack.png`;
const FLAG_SLOTS = "slots";
const SLOT_MAX = 12;

const COLOR_ARROW = 0xff5a45;
const COLOR_AIM = 0xff9829;
const COLOR_LOCK = 0xfff3a0;

const state = {
  /** Прицеливание: { token, slotId } */
  aim: null,
  gfx: null,
  tickerOn: false,
  swallow: new Set(),
  suppressContextUntil: 0,
  pointer: { x: -1, y: -1 }
};

const scope = () => game.system.id;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const stop = (event) => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};

/* -------------------------------------------- */
/*  Слоты действий (флаг токена)                */
/* -------------------------------------------- */

const blankSlot = (id) => ({ id, target: null, targetSlot: null, attackId: null, pick: null, broken: false });

/** Слоты токена (всегда не меньше одного). Прежние «защита» и «комбо» отбрасываются */
export function readSlots(doc) {
  const raw = doc?.getFlag?.(scope(), FLAG_SLOTS);
  if (!Array.isArray(raw) || !raw.length) return [blankSlot("s0")];
  return raw.map((slot, index) => {
    const keep = !slot?.type || slot.type === "attack";
    return {
      id: slot?.id || `s${index}`,
      target: keep ? slot?.target ?? null : null,
      targetSlot: keep ? slot?.targetSlot ?? null : null,
      attackId: keep ? slot?.attackId ?? null : null,
      pick: slot?.pick ?? null,
      broken: !!slot?.broken
    };
  });
}

export async function writeSlots(doc, slots) {
  try {
    await doc.update({ [`flags.${scope()}.${FLAG_SLOTS}`]: slots });
    return true;
  } catch (error) {
    console.error("Fixers-Losers | Не удалось сохранить слоты действий:", error);
    ui.notifications.warn("Не удалось сохранить слоты действий токена.");
    return false;
  }
}

async function patchSlot(doc, slotId, patch) {
  const slots = readSlots(doc);
  const index = slots.findIndex((slot) => slot.id === slotId);
  if (index < 0) return false;
  slots[index] = { ...slots[index], ...patch };
  return writeSlots(doc, slots);
}

const CLEAR = { target: null, targetSlot: null, attackId: null };

/** Атака слота: заявленная, выбранная для этого слота или общая приготовленная на токене */
export function slotAttack(doc, slot) {
  const items = doc?.actor?.items;
  return items?.get(slot?.attackId) ?? items?.get(slot?.pick) ?? getChosenAttack(doc) ?? null;
}

/** Назначить слоту свою атаку (null — брать общую с токена) */
export async function setSlotAttack(token, slotId, itemId) {
  const slot = readSlots(token.document).find((s) => s.id === slotId);
  if (!slot || slot.broken) return;
  const declared = slot.target && combatOf(token);
  if (declared && !game.user.isGM) return ui.notifications.warn("Атака уже заявлена: изменить её может только мастер.");
  await patchSlot(token.document, slotId, declared ? { pick: itemId, attackId: itemId ?? slot.attackId } : { pick: itemId });
}

/** Значок слота под курсором браузера */
function slotAtClient(token, clientX, clientY) {
  const world = clientToWorld(clientX, clientY);
  if (!world) return null;
  const slots = readSlots(token.document);
  return slots.find((slot, index) => {
    const icon = iconPoint(token, index, slots.length);
    return !slot.broken && Math.hypot(world.x - icon.x, world.y - icon.y) <= icon.size * 0.65;
  }) ?? null;
}

/** Чужие слоты, в которые можно целиться: в бою — участников, вне боя — токенов с несколькими действиями */
function targetableSlots(source) {
  const combat = combatOf(source);
  return canvas.tokens.placeables.flatMap((token) => {
    if (token === source || !token.visible) return [];
    const slots = readSlots(token.document);
    if (combat ? !combat.participants.includes(token.id) : slots.length < 2) return [];
    return slots.map((slot, index) => ({ token, slot, index, icon: iconPoint(token, index, slots.length) }))
      .filter((entry) => !entry.slot.broken);
  });
}

const slotUnder = (world, source) => targetableSlots(source)
  .find((e) => Math.hypot(world.x - e.icon.x, world.y - e.icon.y) <= e.icon.size * 0.6) ?? null;

/** Кольца на чужих слотах во время прицеливания: зелёное — это действие можно перехватить */
function drawSlotMarkers(g, source, slotId, hovered) {
  const combat = combatOf(source);
  const speedOf = (tokenId, id) => combat?.entries.find((e) => e.tokenId === tokenId && e.slotId === id)?.speed;
  const own = speedOf(source.id, slotId);

  for (const { token, slot, icon } of targetableSlots(source)) {
    const speed = speedOf(token.id, slot.id);
    const reachable = !combat || slot.target === source.id || (own !== undefined && own > speed);
    const isHovered = hovered?.token === token && hovered.slot.id === slot.id;
    const color = isHovered ? COLOR_LOCK : reachable ? 0x5ec26a : 0x8a7a68;
    g.lineStyle(isHovered ? 4 : 2, color, 1).beginFill(0x000000, 0.35).drawCircle(icon.x, icon.y, icon.size * 0.55).endFill();
  }
}

/* -------------------------------------------- */
/*  Геометрия                                   */
/* -------------------------------------------- */

const boundsOf = (token) => token.bounds ?? new PIXI.Rectangle(token.x, token.y, token.w, token.h);

function centerOf(token) {
  const b = boundsOf(token);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Точка слота действия над токеном (мировые координаты) и размер значка */
function iconPoint(token, slotIndex, count = null) {
  const n = count ?? readSlots(token.document).length;
  const layouts = actionSlotsLayout(token, n);
  const layout = layouts[clamp(slotIndex, 0, layouts.length - 1)];
  return { x: token.x + layout.cx, y: token.y + layout.cy, size: layout.size };
}

/** Точка на границе токена, в которую упирается линия от точки from к его центру */
function edgePoint(from, token, pad = 4) {
  const b = boundsOf(token);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const dx = from.x - cx;
  const dy = from.y - cy;
  const k = Math.max(Math.abs(dx) / (b.width / 2 + pad), Math.abs(dy) / (b.height / 2 + pad));
  if (k <= 1) return { x: cx, y: cy };
  return { x: cx + dx / k, y: cy + dy / k };
}

/** Токен под точкой сцены (кроме исключённого): только видимые персонажи и НПС */
function tokenAt(world, exclude = null) {
  if (!world || !canvas?.tokens) return null;
  const list = canvas.tokens.placeables
    .filter((token) => token !== exclude && token.visible && canView(token.actor))
    .sort((a, b) => (b.document.sort ?? 0) - (a.document.sort ?? 0));
  return list.find((token) => boundsOf(token).contains(world.x, world.y)) ?? null;
}

/* -------------------------------------------- */
/*  Стрелка                                     */
/* -------------------------------------------- */

/** Пунктирная «бегущая» стрелка с наконечником (чёрная обводка + цветная заливка) */
function drawArrow(g, from, to, color, time, weight = 1) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 6) return;

  const unit = clamp((canvas.dimensions?.size ?? 100) / 100, 0.6, 1.6) * weight;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  const headLen = 26 * unit;
  const headHalf = 15 * unit;
  const bodyEnd = Math.max(0, len - headLen * 0.7);
  const dash = 18 * unit;
  const period = dash + 11 * unit;
  const offset = (time * 60 * unit) % period;

  const segments = [];
  for (let s = -offset; s < bodyEnd; s += period) {
    const a = Math.max(0, s);
    const b = Math.min(bodyEnd, s + dash);
    if (b > a) segments.push([a, b]);
  }

  const stroke = (width, col, alpha) => {
    g.lineStyle({ width, color: col, alpha, cap: PIXI.LINE_CAP?.BUTT ?? "butt" });
    for (const [a, b] of segments) {
      g.moveTo(from.x + ux * a, from.y + uy * a);
      g.lineTo(from.x + ux * b, from.y + uy * b);
    }
  };
  stroke(9 * unit, 0x000000, 0.8);
  stroke(5 * unit, color, 1);

  const bx = to.x - ux * headLen;
  const by = to.y - uy * headLen;
  g.lineStyle(3 * unit, 0x000000, 0.9).beginFill(color, 1)
    .drawPolygon([to.x, to.y, bx + px * headHalf, by + py * headHalf, bx - px * headHalf, by - py * headHalf])
    .endFill();
}

/** Рамка-подсветка вокруг токена (наведённая цель или зафиксированная цель) */
function drawTokenHighlight(g, token, color, pulse = 0) {
  const b = boundsOf(token);
  const pad = 4 + pulse * 3;
  g.lineStyle(3, color, 0.95).beginFill(color, 0.1)
    .drawRoundedRect(b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2, 8).endFill();
}

/** Начало стрелки: чуть дальше слота в сторону цели, чтобы стрелка не лежала поверх значка */
function arrowStart(icon, goal) {
  const dx = goal.x - icon.x;
  const dy = goal.y - icon.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: icon.x + (dx / len) * icon.size * 0.55, y: icon.y + (dy / len) * icon.size * 0.55 };
}

/** Стрелка от слота до цели. Столкнувшиеся стрелки встречаются между слотами, ближе к более медленному */
function drawSlotArrow(g, source, slot, index, count, pairs, time) {
  const target = canvas.tokens.get(slot.target);
  if (!target || !source.visible || !target.visible) return;
  const icon = iconPoint(source, index, count);

  const pair = pairs.get(`${source.id}.${slot.id}`);
  const rival = pair && canvas.tokens.get(pair.other.tokenId);
  const rivalSlots = rival ? readSlots(rival.document) : [];
  const rivalIndex = rivalSlots.findIndex((s) => s.id === pair?.other.slotId);
  if (rival?.visible && rivalIndex >= 0) {
    const goal = iconPoint(rival, rivalIndex, rivalSlots.length);
    const rank = compareRank(pair.self, pair.other);
    const dominant = rank > 0 || (rank === 0 && pair.self.order < pair.other.order);
    const share = dominant ? 0.7 : 0.3;
    const meet = { x: icon.x + (goal.x - icon.x) * share, y: icon.y + (goal.y - icon.y) * share };
    drawArrow(g, arrowStart(icon, goal), meet, COLOR_ARROW, time, dominant ? 1.3 : 0.9);
    return;
  }

  // Прицел в конкретное действие цели: стрелка упирается в его значок
  const aimedSlots = slot.targetSlot ? readSlots(target.document) : [];
  const aimedIndex = aimedSlots.findIndex((s) => s.id === slot.targetSlot);
  if (aimedIndex >= 0) {
    const goal = iconPoint(target, aimedIndex, aimedSlots.length);
    drawArrow(g, arrowStart(icon, goal), arrowStart(goal, icon), COLOR_ARROW, time);
    return;
  }

  const from = arrowStart(icon, centerOf(target));
  drawArrow(g, from, edgePoint(from, target), COLOR_ARROW, time);
}

function ensureLayer() {
  if (!canvas?.interface) return null;
  if (!state.gfx || state.gfx.destroyed) {
    state.gfx = new PIXI.Graphics();
    state.gfx.eventMode = "none";
    state.gfx.zIndex = 5000;
    canvas.interface.addChild(state.gfx);
  }
  return state.gfx;
}

/** Каждый кадр: все закреплённые стрелки сцены и стрелка прицеливания */
function frame() {
  if (!canvas?.ready) return;
  const g = ensureLayer();
  if (!g) return;
  g.clear();

  const time = performance.now() / 1000;
  const pairs = arrowPairs(getCombat());

  for (const source of canvas.tokens.placeables) {
    const slots = readSlots(source.document);
    slots.forEach((slot, index) => {
      if (slot.target) drawSlotArrow(g, source, slot, index, slots.length, pairs, time);
    });
  }

  const aim = state.aim;
  if (!aim) return;
  if (aim.token.destroyed) return cancelAim();

  const slots = readSlots(aim.token.document);
  const slotIndex = slots.findIndex((slot) => slot.id === aim.slotId);
  if (slotIndex < 0 || slots[slotIndex].broken) return cancelAim();

  const world = clientToWorld(state.pointer.x, state.pointer.y);
  if (!world) return;
  const aimed = slotUnder(world, aim.token);
  drawSlotMarkers(g, aim.token, aim.slotId, aimed);
  const hover = aimed ? null : tokenAt(world, aim.token);
  const icon = iconPoint(aim.token, slotIndex, slots.length);
  const from = arrowStart(icon, aimed ? aimed.icon : hover ? centerOf(hover) : world);

  if (aimed) {
    drawArrow(g, from, arrowStart(aimed.icon, from), COLOR_LOCK, time);
  } else if (hover) {
    drawTokenHighlight(g, hover, COLOR_LOCK, 0);
    drawArrow(g, from, edgePoint(from, hover), COLOR_LOCK, time);
  } else if (Math.hypot(world.x - icon.x, world.y - icon.y) > icon.size * 0.6) {
    drawArrow(g, from, world, COLOR_AIM, time);
  }
}

/** Тикер работает, только пока есть что рисовать */
function syncTicker() {
  const ticker = canvas?.app?.ticker;
  if (!ticker || !canvas.ready) return;

  const needed = !!state.aim || !!canvas.scene?.tokens?.some((doc) => readSlots(doc).some((slot) => slot.target));
  if (needed && !state.tickerOn) {
    ticker.add(frame);
    state.tickerOn = true;
  } else if (!needed && state.tickerOn) {
    ticker.remove(frame);
    state.tickerOn = false;
    if (state.gfx && !state.gfx.destroyed) state.gfx.clear();
  }
}

/* -------------------------------------------- */
/*  Прицеливание и клик по слоту                */
/* -------------------------------------------- */

function startAim(token, slotId) {
  cancelAim();
  state.aim = { token, slotId };
  ensureLayer();
  syncTicker();
  syncHud(token);
}

function cancelAim() {
  const aim = state.aim;
  if (!aim) return;
  state.aim = null;
  syncTicker();
  if (!aim.token.destroyed) syncHud(aim.token);
}

/** Участвует ли токен в идущем бою (тогда стрелки подчиняются порядку заявки) */
function combatOf(token) {
  const combat = getCombat();
  return combat && combat.phase !== "setup" && combat.participants.includes(token.id) ? combat : null;
}

async function lockTarget(target, targetSlot = null) {
  const { token, slotId } = state.aim;
  const combat = combatOf(token);
  let attackId = null;
  if (combat) {
    if (!combat.participants.includes(target.id)) return ui.notifications.warn(`${target.name} не участвует в бою.`);
    if (currentEntry(combat)?.key !== `${token.id}.${slotId}`) return cancelAim();
    attackId = slotAttack(token.document, readSlots(token.document).find((s) => s.id === slotId))?.id ?? null;
    if (!attackId) return ui.notifications.warn("Выберите атаку: ПКМ по слоту или перетащите атаку на слот или токен.");
    const aimed = combat.entries.find((e) => e.tokenId === target.id && e.slotId === targetSlot);
    const mine = combat.entries.find((e) => e.tokenId === token.id && e.slotId === slotId);
    const theirs = readSlots(target.document).find((s) => s.id === targetSlot);
    if (aimed && theirs?.target && theirs.target !== token.id && mine.speed <= aimed.speed) {
      ui.notifications.warn("Не хватает Скорости, чтобы перевести это действие на себя: атака будет односторонней.");
    }
  }
  cancelAim();
  await patchSlot(token.document, slotId, { target: target.id, targetSlot, attackId });
}

/** ЛКМ: стрелка (Alt — разбить/восстановить); СКМ: добавить слот (Alt — убрать) */
function handleIconClick(token, slotIndex, event) {
  if (state.aim || !token.actor?.isOwner) return;
  const slots = readSlots(token.document);
  const slot = slots[slotIndex];
  if (!slot) return;

  if (event.button === 0 && event.altKey) {
    patchSlot(token.document, slot.id, { ...CLEAR, broken: !slot.broken });
    return;
  }
  if (slot.broken) return;

  if (event.button === 2) {
    openAttackPicker(token, slot, event.clientX, event.clientY);
    return;
  }

  if (event.button === 1) {
    if (event.altKey) {
      if (slots.length <= 1) return ui.notifications.info("У токена должен остаться хотя бы один слот действий.");
      slots.splice(slotIndex, 1);
    } else {
      if (slots.length >= SLOT_MAX) return ui.notifications.info(`Слотов действий не может быть больше ${SLOT_MAX}.`);
      slots.splice(slotIndex + 1, 0, blankSlot(foundry.utils.randomID(6)));
    }
    writeSlots(token.document, slots);
    return;
  }

  const combat = combatOf(token);
  if (slot.target) {
    // В фазе разрешения стрелку заново не навести, поэтому её не снимает никто, включая мастера
    if (combat?.phase === "resolve") return ui.notifications.warn("Идёт фаза разрешения: заявленное действие снять нельзя.");
    if (combat && !game.user.isGM) return ui.notifications.warn("Заявленное действие в бою может отменить только мастер.");
    patchSlot(token.document, slot.id, CLEAR);
    return;
  }
  if (combat) {
    if (combat.phase !== "init") return ui.notifications.warn("Идёт фаза разрешения: новые действия не заявляются.");
    if (currentEntry(combat)?.key !== `${token.id}.${slot.id}`) return ui.notifications.warn("Сейчас не ход этого действия.");
  }
  startAim(token, slot.id);
}

/* -------------------------------------------- */
/*  События мыши и клавиатуры                   */
/* -------------------------------------------- */

function onPointerMove(event) {
  state.pointer.x = event.clientX;
  state.pointer.y = event.clientY;
}

function onPointerDown(event) {
  onPointerMove(event);
  const aim = state.aim;
  if (!aim) return;

  if (event.button === 2) {
    const onCanvas = event.target === getView();
    cancelAim();
    state.suppressContextUntil = performance.now() + 500;
    if (onCanvas) {
      state.swallow.add(2);
      stop(event);
    }
    return;
  }

  // Клики по интерфейсу работают как обычно; ЛКМ по сцене не должна выделять токены
  if (event.button !== 0 || event.target !== getView()) return;
  stop(event);
  state.swallow.add(0);

  const world = clientToWorld(event.clientX, event.clientY);
  if (!world) return;
  const slots = readSlots(aim.token.document);
  const slotIndex = Math.max(0, slots.findIndex((slot) => slot.id === aim.slotId));
  const icon = iconPoint(aim.token, slotIndex, slots.length);
  if (Math.hypot(world.x - icon.x, world.y - icon.y) <= icon.size * 0.65) return cancelAim();

  const aimed = slotUnder(world, aim.token);
  if (aimed) return void lockTarget(aimed.token, aimed.slot.id);
  const hit = tokenAt(world, aim.token);
  if (hit) lockTarget(hit);
}

function onPointerUp(event) {
  if (!state.swallow.has(event.button)) return;
  state.swallow.delete(event.button);
  stop(event);
}

function onContextMenu(event) {
  if (event.target !== getView()) return;
  if (state.aim || performance.now() < state.suppressContextUntil) stop(event);
}

function onKeyDown(event) {
  if (event.key !== "Escape" || !state.aim) return;
  stop(event);
  cancelAim();
}

/* -------------------------------------------- */
/*  Регистрация                                 */
/* -------------------------------------------- */

export function registerTokenActions() {
  registerActionBridge({
    label: "Слот действия",
    isBusy: () => !!state.aim,
    isActive: (token) => state.aim?.token === token
      || readSlots(token.document).some((slot) => slot.target || slot.broken),
    onIconClick: (token, slotIndex, event) => handleIconClick(token, slotIndex, event),
    inCombat: (token) => !!combatOf(token),
    getState: (token) => ({
      slots: readSlots(token.document).map((slot) => {
        const aiming = state.aim?.token === token && state.aim.slotId === slot.id;
        const speed = combatOf(token)?.entries.find((e) => e.tokenId === token.id && e.slotId === slot.id)?.speed;
        // Значки слотов видит только владелец, поэтому выбранную атаку можно показать прямо в слоте
        const own = token.actor?.isOwner && (slot.pick || slot.attackId) ? slotAttack(token.document, slot) : null;
        return { overlay: own ? iconOf(own).path : slot.target ? OVERLAY : null, broken: slot.broken, aiming, active: aiming || !!slot.target, speed };
      })
    }),
    hint: (token, slotIndex) => {
      if (!token.actor?.isOwner) return "Действие другого персонажа";
      const slot = readSlots(token.document)[slotIndex];
      if (slot?.broken) return "Слот разбит · Alt+ЛКМ — восстановить";
      const main = slot?.target ? "ЛКМ — снять стрелку" : "ЛКМ — выбрать цель";
      const attack = slot && slotAttack(token.document, slot);
      return `${attack ? `${attack.name} · ` : ""}${main} · ПКМ — выбрать атаку · Alt+ЛКМ — разбить · СКМ — добавить слот · Alt+СКМ — убрать слот`;
    }
  });

  // Атаку из ряда можно перетащить прямо на значок слота
  registerSlotDrop({
    over: (token, x, y) => !!slotAtClient(token, x, y),
    drop: (token, item, x, y) => {
      const slot = slotAtClient(token, x, y);
      if (slot) setSlotAttack(token, slot.id, item.id);
    }
  });

  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointerDown, { capture: true });
  window.addEventListener("pointerup", onPointerUp, { capture: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("blur", () => state.swallow.clear());

  // Бой изменился — перерисовать слоты и Скорость на всех токенах
  const refreshHud = () => canvas?.tokens?.placeables.forEach((token) => syncHud(token));
  Hooks.on("updateScene", (scene, changes) => {
    if (scene === canvas?.scene && JSON.stringify(changes.flags ?? {}).includes("combat")) refreshHud();
  });
  Hooks.on("canvasReady", () => setTimeout(refreshHud, 300));

  Hooks.on("canvasReady", () => {
    state.aim = null;
    state.gfx = null;
    state.tickerOn = false;
    syncTicker();
  });
  Hooks.on("canvasTearDown", () => {
    state.aim = null;
    state.tickerOn = false;
    if (state.gfx && !state.gfx.destroyed) state.gfx.destroy();
    state.gfx = null;
  });
  for (const hook of ["createToken", "deleteToken", "updateToken"]) Hooks.on(hook, () => syncTicker());
}
