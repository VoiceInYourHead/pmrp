/**
 * Действия токена.
 *
 * Над выделенным токеном выше света показывается ряд слотов действий (пустые значки EmptyAction).
 * ЛКМ по слоту — от него к курсору тянется пунктирная стрелка. Довести её до другого токена и нажать ЛКМ —
 * стрелка фиксируется на нём и предлагает три действия:
 *
 *   - Защита: поверх слота — SkillDefense, на защищаемом токене — крупная иконка Clashable_Guard;
 *   - Комбо: поверх слота — SPEED, на цели — крупная иконка Joint_Combo. Комбо-партнёры потом подтягиваются
 *     в окно столкновения как поддержка соответствующей стороны;
 *   - Столкновение: сначала владельцу цели уходит запрос «Вступить в столкновение / Противодействовать».
 *       · Вступить — открывается выбор атак и окно столкновения, уже заполненное (атакующий, защищающийся,
 *         их атаки и поддержка). Поверх слота — SkillAttack. Когда окно закрывается, слот инициатора и слоты тех,
 *         кто давал отвечающему защиту или комбо, разбиваются, а стрелки и иконки очищаются.
 *       · Противодействовать — слот инициатора разбивается, а проверка (1 красная монета мастера и 1 зелёная
 *         монета игрока) разыгрывается автоматически и уходит в чат.
 *
 * Прочее:
 *   - повторный ЛКМ по слоту с действием снимает его (стрелку и иконки);
 *   - Alt+ЛКМ разбивает слот (StaggerAction) и восстанавливает его обратно. С разбитым слотом ничего делать нельзя,
 *     пока он не восстановлен; при разбитии стрелка пропадает;
 *   - СКМ по слоту добавляет слот, Alt+СКМ убирает его (не меньше одного);
 *   - прицеливание отменяется ПКМ в любом месте экрана (или Esc).
 *
 * Слоты хранятся во флаге токена (flags.<system>.slots = [{ id, type, target, broken }]), поэтому стрелки и иконки
 * на целях видят все. Незаконченное прицеливание — только у того, кто целится.
 */

import {
  canView, actionSlotsLayout, registerActionBridge, syncHud, clientToWorld, getView, getTexture
} from "./token-hud.js";
import { emitSocketMessage, SOCKET_NAMESPACE } from "./socket.js";

const ASSET_PATH = "systems/fixers-losers/assets";
const FLAG_SLOTS = "slots";
/** Прежний формат (одно действие на токен), читается для совместимости */
const FLAG_LEGACY = "action";
const SLOT_MAX = 12;

/** Виды действий: подпись, иконка поверх слота, иконка на цели, цвет стрелки */
export const ACTIONS = {
  defense: {
    label: "Защита",
    overlay: `${ASSET_PATH}/ui_icons/SkillDefense.png`,
    mark: `${ASSET_PATH}/effects/Clashable_Guard.png`,
    color: 0x4aa8ff
  },
  combo: {
    label: "Комбо",
    overlay: `${ASSET_PATH}/ui_icons/SPEED.png`,
    mark: `${ASSET_PATH}/effects/Joint_Combo.png`,
    color: 0xffd23f
  },
  attack: {
    label: "Столкновение",
    overlay: `${ASSET_PATH}/ui_icons/SkillAttack.png`,
    mark: null,
    color: 0xff5a45
  }
};

const COLOR_AIM = 0xff9829;
const COLOR_LOCK = 0xfff3a0;

const state = {
  /** Прицеливание: { token, slotId, locked, hover, menu, requestId } */
  aim: null,
  /** Окно столкновения, запущенное действием: { token, slotId, dialog } */
  clash: null,
  /** Слой со стрелками */
  gfx: null,
  tickerOn: false,
  /** Кнопки, отпускание которых нужно проглотить (их нажатие мы перехватили) */
  swallow: new Set(),
  suppressContextUntil: 0,
  pointer: { x: -1, y: -1 },
  marksQueued: false,
  /** Отправленные запросы владельцу цели: requestId -> { resolve, panel } */
  requests: new Map(),
  /** Полученные запросы (окна выбора): requestId -> Dialog */
  incoming: new Map(),
  /** Запросы, которые инициатор отозвал, пока окно ещё открыто */
  withdrawn: new Set()
};

const scope = () => game.system.id;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const escHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[c]));

const stop = (event) => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};

/* -------------------------------------------- */
/*  Слоты действий (флаг токена)                */
/* -------------------------------------------- */

const blankSlot = (id) => ({ id, type: null, target: null, broken: false });

/** Слоты токена (всегда не меньше одного). Читает и прежний формат с одним действием */
function readSlots(doc) {
  const raw = doc?.getFlag?.(scope(), FLAG_SLOTS);
  if (Array.isArray(raw) && raw.length) {
    return raw.map((slot, index) => ({
      id: slot?.id || `s${index}`,
      type: ACTIONS[slot?.type] ? slot.type : null,
      target: slot?.target ?? null,
      broken: !!slot?.broken
    }));
  }

  const slots = [blankSlot("s0")];
  const legacy = doc?.getFlag?.(scope(), FLAG_LEGACY);
  if (legacy?.type && ACTIONS[legacy.type]) {
    slots[0].type = legacy.type;
    slots[0].target = legacy.target ?? null;
  }
  return slots;
}

/** Действие слота: { type, target: TokenDocument } или null (если действия нет или цель пропала) */
function slotAction(doc, slot) {
  if (!slot?.type) return null;
  const target = doc.parent?.tokens?.get(slot.target);
  return target ? { type: slot.type, target } : null;
}

const hasAction = (doc) => readSlots(doc).some((slot) => !!slot.type);

async function writeSlots(doc, slots) {
  try {
    await doc.update({
      [`flags.${scope()}.${FLAG_SLOTS}`]: slots,
      [`flags.${scope()}.-=${FLAG_LEGACY}`]: null
    });
    return true;
  } catch (error) {
    console.error("Fixers-Losers | Не удалось сохранить слоты действий:", error);
    ui.notifications.warn("Не удалось сохранить слоты действий токена.");
    return false;
  }
}

/** Изменить поля одного слота (по id) */
async function patchSlot(doc, slotId, patch) {
  if (!doc?.parent) return false;
  const slots = readSlots(doc);
  const index = slots.findIndex((slot) => slot.id === slotId);
  if (index < 0) return false;
  slots[index] = { ...slots[index], ...patch };
  return writeSlots(doc, slots);
}

const CLEAR = { type: null, target: null };
const BREAK = { type: null, target: null, broken: true };

/**
 * Снять действие слота или разбить его. Если прав на чужой токен нет (например, это токен другого игрока),
 * просим сделать это ГМ.
 * @param {"clear"|"break"} op
 */
async function slotOp(doc, slotId, op) {
  if (!doc?.parent) return;
  if (doc.isOwner) {
    await patchSlot(doc, slotId, op === "break" ? BREAK : CLEAR);
    return;
  }
  emitSocketMessage("tokenSlotOp", { sceneId: doc.parent.id, tokenId: doc.id, slotId, op });
}

/** Токен (документ), который уже применил действие этого типа на цель, в любом из своих слотов */
function takenBy(type, target) {
  for (const doc of target.document.parent.tokens) {
    if (readSlots(doc).some((slot) => slot.type === type && slot.target === target.id)) return doc;
  }
  return null;
}

async function addSlot(token, index) {
  const slots = readSlots(token.document);
  if (slots.length >= SLOT_MAX) {
    ui.notifications.info(`Слотов действий не может быть больше ${SLOT_MAX}.`);
    return;
  }
  slots.splice(index + 1, 0, blankSlot(foundry.utils.randomID(6)));
  await writeSlots(token.document, slots);
}

async function removeSlot(token, index) {
  const slots = readSlots(token.document);
  if (slots.length <= 1) {
    ui.notifications.info("У токена должен остаться хотя бы один слот действий.");
    return;
  }
  slots.splice(index, 1);
  await writeSlots(token.document, slots);
}

/** Alt+ЛКМ: разбить слот (со снятием действия) или восстановить разбитый */
async function toggleBroken(token, slotId) {
  const slot = readSlots(token.document).find((item) => item.id === slotId);
  if (!slot) return;
  await patchSlot(token.document, slotId, slot.broken ? { broken: false } : BREAK);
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
function drawArrow(g, from, to, color, time) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 6) return;

  const unit = clamp((canvas.dimensions?.size ?? 100) / 100, 0.6, 1.6);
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

/** Стрелка от слота источника до границы цели */
function drawArrowBetween(g, source, slotIndex, count, target, color, time) {
  const icon = iconPoint(source, slotIndex, count);
  const from = arrowStart(icon, centerOf(target));
  drawArrow(g, from, edgePoint(from, target), color, time);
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

/** Каждый кадр: все закреплённые стрелки сцены + стрелка прицеливания */
function frame() {
  if (!canvas?.ready) return;
  const g = ensureLayer();
  if (!g) return;
  g.clear();

  const time = performance.now() / 1000;

  for (const source of canvas.tokens.placeables) {
    // Иконки комбо и защиты на цели медленно «дышат»
    const pulse = source._flMarks?._pulse;
    if (pulse && !source._flMarks.destroyed) {
      for (const mark of pulse) {
        if (mark.sprite.destroyed || mark.glow.destroyed) continue;
        const wave = Math.sin(time * 1.7 + mark.phase);
        const scale = 1 + 0.08 * wave;
        mark.sprite.scale.set(mark.base * scale);
        mark.glow.scale.set(mark.base * 1.14 * scale);
        mark.glow.alpha = 0.6 + 0.25 * wave;
      }
    }

    const slots = readSlots(source.document);
    slots.forEach((slot, index) => {
      const action = slotAction(source.document, slot);
      if (!action) return;
      const target = action.target.object;
      if (!target || !source.visible || !target.visible) return;
      drawArrowBetween(g, source, index, slots.length, target, ACTIONS[action.type].color, time);
    });
  }

  const aim = state.aim;
  if (!aim) return;

  if (aim.token.destroyed) {
    cancelAim();
    return;
  }

  const slots = readSlots(aim.token.document);
  const slotIndex = slots.findIndex((slot) => slot.id === aim.slotId);
  if (slotIndex < 0 || slots[slotIndex].broken) {
    cancelAim();
    return;
  }

  if (aim.locked) {
    drawTokenHighlight(g, aim.locked, COLOR_LOCK, (Math.sin(time * 5) + 1) / 2);
    drawArrowBetween(g, aim.token, slotIndex, slots.length, aim.locked, COLOR_LOCK, time);
    return;
  }

  const world = clientToWorld(state.pointer.x, state.pointer.y);
  if (!world) return;

  const hover = tokenAt(world, aim.token);
  aim.hover = hover;

  const icon = iconPoint(aim.token, slotIndex, slots.length);
  const goal = hover ? centerOf(hover) : world;
  const from = arrowStart(icon, goal);
  const len = Math.hypot(goal.x - icon.x, goal.y - icon.y);

  if (hover) {
    drawTokenHighlight(g, hover, COLOR_LOCK, 0);
    drawArrow(g, from, edgePoint(from, hover), COLOR_LOCK, time);
  } else if (len > icon.size * 0.6) {
    drawArrow(g, from, world, COLOR_AIM, time);
  }
}

/** Тикер работает, только пока есть что рисовать (действия на сцене, иконки на целях или прицеливание) */
function syncTicker() {
  const ticker = canvas?.app?.ticker;
  if (!ticker || !canvas.ready) return;

  const needed = !!state.aim || canvas.scene?.tokens?.some((doc) => hasAction(doc));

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
/*  Иконки на целях (Guard / Combo)             */
/* -------------------------------------------- */

async function rebuildMarks(token, types) {
  const seq = (token._flMarkSeq = (token._flMarkSeq ?? 0) + 1);

  if (token._flMarks) {
    if (!token._flMarks.destroyed) token._flMarks.destroy({ children: true });
    token._flMarks = null;
  }
  if (!types.length) return;

  const textures = await Promise.all(types.map((type) => getTexture(ACTIONS[type].mark)));
  if (token.destroyed || token._flMarkSeq !== seq) return;

  const box = new PIXI.Container();
  box.eventMode = "none";
  box.zIndex = 900;
  box._pulse = [];

  const cx = token.w / 2;
  const cy = token.h / 2;
  const size = Math.min(token.w, token.h) * (types.length > 1 ? 0.55 : 0.8);

  textures.forEach((texture, index) => {
    if (!texture) return;
    const base = size / Math.max(texture.width, texture.height);
    const position = [cx + (index - (types.length - 1) / 2) * size * 0.85, cy];

    // сияние: размытая копия иконки цвета действия под ней
    const glow = new PIXI.Sprite(texture);
    glow.anchor.set(0.5);
    glow.tint = ACTIONS[types[index]].color;
    glow.position.set(...position);
    glow.scale.set(base * 1.14);
    glow.alpha = 0.7;
    glow.filters = [new PIXI.BlurFilter(Math.max(4, size * 0.07), 2)];
    box.addChild(glow);

    const sprite = new PIXI.Sprite(texture);
    sprite.anchor.set(0.5);
    sprite.scale.set(base);
    sprite.alpha = 0.95;
    sprite.position.set(...position);
    box.addChild(sprite);

    box._pulse.push({ sprite, glow, base, phase: index * 1.3 });
  });

  token.addChild(box);
  token._flMarks = box;
  // HUD должен остаться поверх иконок
  if (token._flHud && !token._flHud.destroyed) token.addChild(token._flHud);
}

/** Пересчитать, какие иконки должны висеть на каких токенах */
function refreshMarks() {
  state.marksQueued = false;
  if (!canvas?.ready || !canvas.tokens || !canvas.scene) return;

  const incoming = new Map();
  for (const doc of canvas.scene.tokens) {
    if (doc.hidden && !game.user.isGM) continue;
    for (const slot of readSlots(doc)) {
      const action = slotAction(doc, slot);
      if (!action || !ACTIONS[action.type].mark) continue;
      const list = incoming.get(action.target.id) ?? [];
      list.push(action.type);
      incoming.set(action.target.id, list);
    }
  }

  for (const token of canvas.tokens.placeables) {
    const types = [...new Set(incoming.get(token.id) ?? [])].sort();
    const signature = types.join(",");
    if (token._flMarkSig === signature && (!signature || (token._flMarks && !token._flMarks.destroyed))) continue;
    token._flMarkSig = signature;
    rebuildMarks(token, types);
  }

  syncTicker();
}

function scheduleMarks() {
  if (state.marksQueued) return;
  state.marksQueued = true;
  requestAnimationFrame(refreshMarks);
}

/* -------------------------------------------- */
/*  Прицеливание и меню                         */
/* -------------------------------------------- */

function startAim(token, slotId) {
  cancelAim();
  state.aim = { token, slotId, locked: null, hover: null, menu: null, requestId: null };
  ensureLayer();
  syncTicker();
  syncHud(token);
}

function hideMenu() {
  const aim = state.aim;
  if (aim?.menu) {
    aim.menu.remove();
    aim.menu = null;
  }
}

/** Закрыть прицеливание (без сохранения действия) */
function cancelAim() {
  const aim = state.aim;
  if (!aim) return;
  if (aim.requestId) cancelRequest(aim.requestId);
  hideMenu();
  state.aim = null;
  syncTicker();
  if (!aim.token.destroyed) syncHud(aim.token);
}

function showMenu(clientX, clientY) {
  const aim = state.aim;
  if (!aim?.locked) return;
  hideMenu();

  const el = document.createElement("div");
  el.className = "fl-action-menu";
  el.innerHTML = `
    <div class="fl-action-menu-title">${escHtml(aim.token.name)} <span>→</span> ${escHtml(aim.locked.name)}</div>
    ${Object.entries(ACTIONS).map(([type, cfg]) => {
      // Комбо и защита на одной цели — не более одного раза: занятый пункт неактивен
      const owner = (type === "defense" || type === "combo") ? takenBy(type, aim.locked) : null;
      return `
      <button type="button" class="fl-action-menu-item" data-action="${type}" ${owner ? `disabled title="Уже действует: ${escHtml(owner.name)}"` : ""}>
        <img src="${cfg.overlay}" alt="" />
        <span>${escHtml(cfg.label)}</span>
        ${owner ? `<small>уже есть</small>` : ""}
      </button>`;
    }).join("")}
  `;
  el.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-action]");
    if (!button || button.disabled) return;
    event.preventDefault();
    chooseAction(button.dataset.action);
  });
  document.body.appendChild(el);

  // рядом с курсором, но не за краем окна
  const rect = el.getBoundingClientRect();
  el.style.left = `${Math.round(clamp(clientX + 18, 8, window.innerWidth - rect.width - 8))}px`;
  el.style.top = `${Math.round(clamp(clientY - 24, 8, window.innerHeight - rect.height - 8))}px`;

  aim.menu = el;
}

function lockTarget(target, event) {
  const aim = state.aim;
  if (!aim || target === aim.token) return;
  aim.locked = target;
  showMenu(event.clientX, event.clientY);
}

async function chooseAction(type) {
  const aim = state.aim;
  if (!aim?.locked || !ACTIONS[type]) return;
  const { token: source, slotId, locked: target } = aim;

  if (type === "attack") {
    hideMenu();

    // Сначала владелец цели решает: вступить в столкновение или противодействовать
    const answer = await askResponder(aim, source, target);
    if (state.aim !== aim) return;

    if (answer.choice === "cancel") {
      showMenu(state.pointer.x, state.pointer.y);
      return;
    }

    if (answer.choice === "counter") {
      const resolved = await resolveCounter(source, slotId, target, answer.counter);
      if (state.aim !== aim) return;
      if (resolved) cancelAim();
      else showMenu(state.pointer.x, state.pointer.y);
      return;
    }

    const started = await startClash(source, slotId, target);
    if (state.aim !== aim) return;
    if (started) cancelAim();
    else showMenu(state.pointer.x, state.pointer.y);
    return;
  }

  // Защита и комбо применяются к токену не более одного раза каждое
  const owner = takenBy(type, target);
  if (owner) {
    ui.notifications.warn(`На ${target.name} уже действует «${ACTIONS[type].label}» (${owner.name}).`);
    return;
  }

  // Защита и комбо просто сохраняются: стрелка и иконки рисуются по флагу токена
  const saved = await patchSlot(source.document, slotId, { type, target: target.id });
  if (saved) cancelAim();
}

/* -------------------------------------------- */
/*  Клик по слоту                               */
/* -------------------------------------------- */

/**
 * @param {Token} token
 * @param {number} slotIndex
 * @param {MouseEvent} event  ЛКМ: действие (Alt — разбить/восстановить); СКМ: добавить слот (Alt — убрать)
 */
function handleIconClick(token, slotIndex, event) {
  if (state.aim) return;

  const slots = readSlots(token.document);
  const slot = slots[slotIndex];
  if (!slot) return;

  // Разбитый слот: с ним можно только восстановить его (Alt+ЛКМ)
  if (slot.broken) {
    if (event.button === 0 && event.altKey) toggleBroken(token, slot.id);
    return;
  }

  // СКМ — добавить слот, Alt+СКМ — убрать этот слот
  if (event.button === 1) {
    if (event.altKey) removeSlot(token, slotIndex);
    else addSlot(token, slotIndex);
    return;
  }

  if (event.altKey) {
    toggleBroken(token, slot.id);
    return;
  }

  if (slot.type) {
    // Идущее столкновение не обрываем: возвращаем его окно
    if (slot.type === "attack" && state.clash?.token === token && state.clash.slotId === slot.id && state.clash.dialog?.rendered) {
      state.clash.dialog.bringToTop?.();
      return;
    }
    patchSlot(token.document, slot.id, CLEAR);
    return;
  }

  startAim(token, slot.id);
}

/* -------------------------------------------- */
/*  Запрос владельцу цели                       */
/* -------------------------------------------- */

/** Кому отправить запрос: сначала игроку-владельцу, который сейчас в сессии, иначе мастеру */
function pickResponder(actor) {
  const owners = game.users.filter((user) => user.active && !user.isGM && actor?.testUserPermission(user, "OWNER"));
  return owners[0] ?? game.users.activeGM ?? null;
}

/**
 * Какое противодействие применить. Берётся из листа персонажа: одно — берётся сразу, несколько — предлагается выбрать.
 * Если противодействий у актёра нет (например, у НПС), предлагаются три базовых типа.
 * @returns {Promise<{id: string|null, type: string, name: string}|null>}  null — отмена
 */
function pickCounter(actor) {
  const cfg = CONFIG.FIXERSLOSERS;
  const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

  const owned = (actor?.items?.filter?.((item) => item.type === "counter") ?? []).map((item) => ({
    id: item.id,
    type: cfg.counterTypes[item.system?.counterType] ? item.system.counterType : "dodge",
    name: item.name
  }));

  if (owned.length === 1) return Promise.resolve(owned[0]);

  const options = owned.length
    ? owned
    : Object.entries(cfg.counterTypes).map(([type, label]) => ({ id: null, type, name: label }));
  if (!DialogV1) return Promise.resolve(options[0]);

  const optionsHtml = options.map((entry, index) =>
    `<option value="${index}">${escHtml(entry.name)} — ${escHtml(cfg.counterTypes[entry.type])}</option>`).join("");

  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    new DialogV1({
      title: "Противодействие",
      content: `<form class="fl-clash-setup">
        <div class="form-group">
          <label>${escHtml(actor.name)} — ${owned.length ? "противодействие" : "тип противодействия (в листе нет карточек)"}</label>
          <select name="counter">${optionsHtml}</select>
        </div>
      </form>`,
      buttons: {
        ok: {
          icon: '<i class="fas fa-check"></i>',
          label: "Противодействовать",
          callback: (html) => done(options[Number(html.find('[name="counter"]').val())] ?? options[0])
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => done(null) }
      },
      default: "ok",
      close: () => done(null)
    }, { width: 420 }).render(true);
  });
}

/**
 * Окно выбора у владельца цели: «Вступить в столкновение» или «Противодействовать».
 * При противодействии тут же выбирается какое (по карточкам листа персонажа).
 * @returns {Promise<{choice: "clash"|"counter"|"cancel", counter?: object}>}
 */
function promptCounterChoice(request) {
  const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;
  if (!DialogV1) return Promise.resolve({ choice: "clash" });

  return new Promise((resolve) => {
    let settled = false;
    // Пока открыто второе окно (выбор противодействия), закрытие первого не считается отменой
    let busy = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      state.incoming.delete(request.requestId);
      resolve(value);
    };

    const dialog = new DialogV1({
      title: "Столкновение",
      content: `<p><strong>${escHtml(request.initiatorName)}</strong> хочет вступить в столкновение с <strong>${escHtml(request.targetName)}</strong>.</p>
        <p>Что вы выберете?</p>`,
      buttons: {
        clash: {
          icon: '<i class="fas fa-swords"></i>',
          label: "Вступить в столкновение",
          callback: () => done({ choice: "clash" })
        },
        counter: {
          icon: '<i class="fas fa-shield-halved"></i>',
          label: "Противодействовать",
          callback: async () => {
            busy = true;
            const actor = game.scenes.get(request.sceneId)?.tokens.get(request.targetTokenId)?.actor;
            const counter = actor ? await pickCounter(actor) : null;
            done(counter ? { choice: "counter", counter } : { choice: "cancel" });
          }
        }
      },
      default: "clash",
      close: () => { if (!busy) done({ choice: "cancel" }); }
    }, { width: 460 });

    state.incoming.set(request.requestId, dialog);
    dialog.render(true);
  });
}

/** Панель «Ожидание ответа» у инициатора */
function showWaitPanel(requestId, name, onCancel) {
  const el = document.createElement("div");
  el.className = "fl-action-wait";
  el.innerHTML = `
    <span>Ожидание ответа: <strong>${escHtml(name)}</strong>…</span>
    <button type="button">Отмена</button>`;
  el.querySelector("button").addEventListener("click", (event) => {
    event.preventDefault();
    onCancel();
  });
  document.body.appendChild(el);
  return el;
}

/** Отозвать отправленный запрос (инициатор передумал) */
function cancelRequest(requestId) {
  const pending = state.requests.get(requestId);
  if (!pending) return;
  state.requests.delete(requestId);
  pending.panel?.remove();
  emitSocketMessage("counterCancel", { requestId });
  pending.resolve({ choice: "cancel" });
}

/**
 * Спросить владельца цели. Возвращает { choice: "clash" | "counter" | "cancel", counter? }.
 * Если отвечать некому (никого нет в сессии), считаем, что столкновение принято.
 */
async function askResponder(aim, source, target) {
  const responder = pickResponder(target.actor);
  if (!responder) return { choice: "clash" };

  const request = {
    requestId: foundry.utils.randomID(10),
    userId: responder.id,
    initiatorName: source.name,
    targetName: target.name,
    sceneId: target.document.parent.id,
    targetTokenId: target.id
  };

  // Владелец цели — тот же пользователь: спрашиваем здесь же
  if (responder.id === game.user.id) return promptCounterChoice(request);

  return new Promise((resolve) => {
    const panel = showWaitPanel(request.requestId, responder.name, () => cancelRequest(request.requestId));
    state.requests.set(request.requestId, {
      resolve: (value) => {
        panel.remove();
        if (aim.requestId === request.requestId) aim.requestId = null;
        resolve(value);
      },
      panel
    });
    aim.requestId = request.requestId;
    emitSocketMessage("counterRequest", request);
  });
}

/* -------------------------------------------- */
/*  Противодействие                             */
/* -------------------------------------------- */

const damageOf = (attack) => Math.max(0, Math.floor(Number(attack?.system?.damage) || 0));

/** Нанести урон токену: если на него нет прав (чужой токен), просим ГМ */
async function dealDamage(token, amount, label) {
  const actor = token?.actor;
  if (!actor || amount <= 0) return;
  if (actor.isOwner) {
    await actor.takeDamage(amount, label);
    return;
  }
  if (!game.users.activeGM) {
    ui.notifications.warn(`Нет мастера в сессии: урон ${amount} по «${token.name}» нужно нанести вручную.`);
    return;
  }
  emitSocketMessage("tokenDamage", { sceneId: token.document.parent.id, tokenId: token.id, amount, label });
}

/**
 * Окно у инициатора: какой атакой он ударил (от неё зависит урон), а при «Выпаде» — ещё и какой атакой
 * отвечает противодействующий. Возвращает { attack, defenderAttack } или null (отмена).
 */
function promptCounterSetup(source, target, counter) {
  const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;
  const cfg = CONFIG.FIXERSLOSERS;

  const attacker = source.actor;
  const defender = target.actor;
  const attackerAttacks = attacksOf(attacker);
  const defenderAttacks = attacksOf(defender);
  const needDefenderAttack = counter.type === "lunge";

  if (!attackerAttacks.length) {
    ui.notifications.warn(`У ${attacker.name} нет атак: нечем бить.`);
    return Promise.resolve(null);
  }
  if (!DialogV1) return Promise.resolve({ attack: attackerAttacks[0], defenderAttack: defenderAttacks[0] ?? null });

  const option = (item, selected) =>
    `<option value="${item.id}" ${selected ? "selected" : ""}>${escHtml(item.name)} — урон ${damageOf(item)}</option>`;

  const content = `
    <form class="fl-clash-setup">
      <p>${escHtml(target.name)} противодействует: <strong>${escHtml(counter.name)}</strong> (${escHtml(cfg.counterTypes[counter.type])}).</p>
      <div class="form-group">
        <label>${escHtml(attacker.name)} — атака</label>
        <select name="attack">${attackerAttacks.map((item, index) => option(item, index === 0)).join("")}</select>
      </div>
      ${needDefenderAttack ? `
      <div class="form-group">
        <label>${escHtml(defender.name)} — атака в ответ</label>
        <select name="defenderAttack">
          ${defenderAttacks.length
            ? defenderAttacks.map((item, index) => option(item, index === 0)).join("")
            : `<option value="">— нет атак (урон 0) —</option>`}
        </select>
      </div>` : ""}
    </form>`;

  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    new DialogV1({
      title: `Противодействие: ${target.name} → ${source.name}`,
      content,
      buttons: {
        ok: {
          icon: '<i class="fas fa-check"></i>',
          label: "Применить",
          callback: (html) => {
            const attack = attacker.items.get(html.find('[name="attack"]').val());
            const defenderId = needDefenderAttack ? html.find('[name="defenderAttack"]').val() : null;
            done({ attack, defenderAttack: defenderId ? defender.items.get(defenderId) : null });
          }
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => done(null) }
      },
      default: "ok",
      close: () => done(null)
    }, { width: 460 }).render(true);
  });
}

/**
 * Разыграть противодействие. Слот инициатора разбивается. Дальше по типу противодействия из листа персонажа
 * («игрок» — противодействующий, «мастер» — инициатор столкновения):
 *
 *  - Уклонение: проверка с 1 зелёной монетой игрока и 1 красной монетой мастера. Победа игрока — ничего,
 *    победа мастера — игрок получает урон атаки мастера ×2;
 *  - Блок: без проверки, игрок получает урон атаки мастера;
 *  - Выпад: без проверки, игрок получает урон атаки мастера ×2, а мастер — урон атаки игрока ×2 и ещё +3.
 *
 * Результат уходит в чат, урон наносится автоматически.
 * @returns {Promise<boolean>}  false, если инициатор отменил выбор атак
 */
async function resolveCounter(source, slotId, target, counter) {
  const cfg = CONFIG.FIXERSLOSERS;
  counter ??= { id: null, type: "dodge", name: cfg.counterTypes.dodge };
  const type = cfg.counterTypes[counter.type] ? counter.type : "dodge";

  const setup = await promptCounterSetup(source, target, { ...counter, type });
  if (!setup?.attack) return false;

  await patchSlot(source.document, slotId, BREAK);

  const attackDamage = damageOf(setup.attack);
  const replyDamage = damageOf(setup.defenderAttack);

  let toTarget = 0;
  let toSource = 0;
  let check = null;
  const lines = [];

  if (type === "dodge") {
    const roll = await new Roll("1d2").evaluate();
    const coin = roll.total === 1 ? "green" : "red";
    check = { coin, success: coin === "green" };
    if (!check.success) {
      toTarget = attackDamage * 2;
      lines.push(`${escHtml(target.name)} получает <strong>${toTarget}</strong> урона («${escHtml(setup.attack.name)}»: ${attackDamage} ×2)`);
    } else {
      lines.push(`${escHtml(target.name)} уклоняется — урон не получен`);
    }
  } else if (type === "block") {
    toTarget = attackDamage;
    lines.push(`${escHtml(target.name)} получает <strong>${toTarget}</strong> урона («${escHtml(setup.attack.name)}»)`);
  } else {
    toTarget = attackDamage * 2;
    toSource = replyDamage * 2 + 3;
    lines.push(`${escHtml(target.name)} получает <strong>${toTarget}</strong> урона («${escHtml(setup.attack.name)}»: ${attackDamage} ×2)`);
    lines.push(`${escHtml(source.name)} получает <strong>${toSource}</strong> урона (${setup.defenderAttack ? `«${escHtml(setup.defenderAttack.name)}»: ${replyDamage}` : "атаки нет: 0"} ×2 +3)`);
  }

  const checkHtml = check ? `
      <div class="fixers-losers-coin-draw-results">
        <h4>${cfg.uiIcon("box")} Состав мешка:</h4>
        <ul class="coin-list">
          <li>${cfg.coinImg("green")} ${cfg.coinColors.green.label}: 1 (игрок)</li>
          <li>${cfg.coinImg("red")} ${cfg.coinColors.red.label}: 1 (мастер)</li>
        </ul>
        <h4>${cfg.uiIcon("dice")} Результат вытягивания:</h4>
        <p>${cfg.coinImg(check.coin)} ${cfg.coinColors[check.coin].label} — ${check.success
          ? `<span class="success">Уклонение удалось!</span>`
          : `<span class="failure">Уклониться не удалось!</span>`}</p>
      </div>` : "";

  const html = `
    <div class="fixers-losers-chat coin-pool-result counter-result">
      <h3>${cfg.uiIcon(type)} ${escHtml(counter.name)} — ${escHtml(cfg.counterTypes[type])}</h3>
      <p><strong>${escHtml(target.name)}</strong> противодействует <strong>${escHtml(source.name)}</strong></p>
      ${checkHtml}
      <ul>${lines.map((line) => `<li>${line}</li>`).join("")}</ul>
      <p><em>Слот действия «${escHtml(source.name)}» разбит.</em></p>
    </div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: target.actor, token: target.document }),
    content: html
  });

  const label = `Противодействие: ${counter.name}`;
  await dealDamage(target, toTarget, label);
  await dealDamage(source, toSource, label);

  cfg.announce?.(target.actor, "Противодействие");
  return true;
}

/* -------------------------------------------- */
/*  Столкновение                                */
/* -------------------------------------------- */

/** Токены с комбо, направленным на этот токен (комбо-партнёры) */
function comboPartners(token, exclude) {
  const list = [];
  for (const doc of canvas.scene.tokens) {
    if (doc.id === token.id || doc.id === exclude.id) continue;
    const gives = readSlots(doc).some((slot) => slot.type === "combo" && slot.target === token.id);
    if (gives && canView(doc.actor)) list.push(doc);
  }
  return list;
}

const attacksOf = (actor) => actor?.items?.filter?.((item) => item.type === "attack") ?? [];
const attackCost = (item) => Number(item?.system?.calculatedCost ?? item?.system?.light ?? 0) || 0;

/** Окно выбора атак перед столкновением: атакующий, защищающийся и их поддержка уже подставлены */
function promptClashSetup(source, target, supports) {
  const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

  const attacker = source.actor;
  const defender = target.actor;
  const attackerAttacks = attacksOf(attacker);
  const defenderAttacks = attacksOf(defender);
  const light = Number(attacker.system.light?.value ?? 0) || 0;
  const preferred = attackerAttacks.find((item) => attackCost(item) <= light) ?? attackerAttacks[0];

  const option = (item, selected) =>
    `<option value="${item.id}" ${selected ? "selected" : ""}>${escHtml(item.name)} — урон ${Number(item.system?.damage) || 0}, свет ${attackCost(item)}</option>`;

  const supportLine = (label, docs) => docs.length
    ? `<p class="fl-clash-setup-support"><strong>${escHtml(label)}:</strong> ${docs.map((doc) => escHtml(doc.name)).join(", ")}</p>`
    : "";

  const content = `
    <form class="fl-clash-setup">
      <div class="form-group">
        <label>${escHtml(attacker.name)} — атака</label>
        <select name="attack">${attackerAttacks.map((item) => option(item, item === preferred)).join("")}</select>
      </div>
      <div class="form-group">
        <label>${escHtml(defender.name)} — атака</label>
        <select name="defenderAttack">
          <option value="">— без выбранной атаки —</option>
          ${defenderAttacks.map((item, index) => option(item, index === 0)).join("")}
        </select>
      </div>
      ${supportLine(`Поддержка ${attacker.name} (комбо)`, supports.self)}
      ${supportLine(`Поддержка ${defender.name} (комбо)`, supports.opponent)}
      <p class="notes">«Глобально» — окно откроется у всех участников сессии, «Локально» — только у вас.</p>
    </form>`;

  return new Promise((resolve) => {
    if (!DialogV1) {
      resolve(null);
      return;
    }

    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const read = (html, mode) => {
      const attack = attacker.items.get(html.find('[name="attack"]').val());
      const defenderId = html.find('[name="defenderAttack"]').val();
      done({ attack, defenderAttack: defenderId ? defender.items.get(defenderId) : null, mode });
    };

    new DialogV1({
      title: `Столкновение: ${attacker.name} → ${defender.name}`,
      content,
      buttons: {
        global: { icon: '<i class="fas fa-globe"></i>', label: "Глобально", callback: (html) => read(html, "global") },
        local: { icon: '<i class="fas fa-user"></i>', label: "Локально", callback: (html) => read(html, "local") },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => done(null) }
      },
      default: "global",
      close: () => done(null)
    }, { width: 460 }).render(true);
  });
}

/**
 * После столкновения: слот инициатора и слоты тех, кто давал отвечающему защиту или комбо, разбиваются;
 * комбо и защита, направленные на самого инициатора, просто снимаются (вместе со стрелками и иконками).
 */
async function settleAfterClash(source, slotId, target) {
  const scene = source.document?.parent;
  if (!scene) return;

  const jobs = [];
  for (const doc of scene.tokens) {
    for (const slot of readSlots(doc)) {
      if (slot.type !== "combo" && slot.type !== "defense") continue;
      if (slot.target === target.id) jobs.push([doc, slot.id, "break"]);
      else if (slot.target === source.id) jobs.push([doc, slot.id, "clear"]);
    }
  }

  await slotOp(source.document, slotId, "break");
  for (const [doc, id, op] of jobs) await slotOp(doc, id, op);
}

/** Запустить столкновение между токенами. Возвращает true, если окно открыто */
async function startClash(source, slotId, target) {
  const attacker = source.actor;
  const defender = target.actor;
  if (!attacker || !defender) return false;

  if (!attacksOf(attacker).length) {
    ui.notifications.warn(`У ${attacker.name} нет атак.`);
    return false;
  }

  const supports = {
    self: comboPartners(source, target),
    opponent: comboPartners(target, source)
  };

  const setup = await promptClashSetup(source, target, supports);
  if (!setup?.attack) return false;

  const { ClashDialog, ClashBroadcast } = game.fixerslosers ?? {};
  if (!ClashDialog) {
    ui.notifications.error("ClashDialog не найден! Проверьте инициализацию системы.");
    return false;
  }

  const lightNeeded = attackCost(setup.attack);
  const lightHas = Number(attacker.system.light?.value ?? 0) || 0;
  if (lightHas < lightNeeded) {
    ui.notifications.warn(`Недостаточно света! Требуется: ${lightNeeded}, доступно: ${lightHas}`);
    return false;
  }

  // Поддержка: первый комбо-партнёр стороны и его первая атака (в окне можно поменять)
  const supportSlot = (docs) => {
    const doc = docs[0];
    if (!doc?.actor) return null;
    return { key: `token:${doc.id}`, actor: doc.actor, attack: attacksOf(doc.actor)[0] ?? null };
  };

  const prefill = (dialog) => {
    if (setup.defenderAttack) dialog._setOpponentAttack(setup.defenderAttack);
    const self = supportSlot(supports.self);
    const opponent = supportSlot(supports.opponent);
    if (self) dialog.support.self = self;
    if (opponent) dialog.support.opponent = opponent;
  };

  // Столкновение закончено, прервано или закрыто — разбиваем слоты и убираем стрелки
  const onClose = async () => {
    if (state.clash?.token === source && state.clash.slotId === slotId) state.clash = null;
    await settleAfterClash(source, slotId, target);
  };

  if (!(await patchSlot(source.document, slotId, { type: "attack", target: target.id }))) return false;

  let dialog = null;
  if (setup.mode === "global" && ClashBroadcast) {
    dialog = ClashBroadcast.start(attacker, setup.attack, defender, { prefill, onClose });
  } else {
    dialog = new ClashDialog(attacker, setup.attack, defender, { onClose });
    prefill(dialog);
    dialog.render(true);
  }

  if (!dialog) {
    await patchSlot(source.document, slotId, CLEAR);
    return false;
  }

  state.clash = { token: source, slotId, dialog };
  return true;
}

/* -------------------------------------------- */
/*  События мыши и клавиатуры                   */
/* -------------------------------------------- */

function onPointerMove(event) {
  state.pointer.x = event.clientX;
  state.pointer.y = event.clientY;
}

function onPointerDown(event) {
  state.pointer.x = event.clientX;
  state.pointer.y = event.clientY;

  const aim = state.aim;
  if (!aim) return;

  // ПКМ в любом месте экрана отменяет прицеливание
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

  if (event.button !== 0) return;
  if (event.target?.closest?.(".fl-action-menu, .fl-action-wait")) return;

  // Клики по интерфейсу (боковая панель, окна) работают как обычно
  if (event.target !== getView()) return;

  // Пока идёт прицеливание, ЛКМ по сцене не должна выделять токены и снимать выделение
  stop(event);
  state.swallow.add(0);

  const world = clientToWorld(event.clientX, event.clientY);
  if (!world) return;

  // Повторный клик по самому слоту — отмена
  const slots = readSlots(aim.token.document);
  const slotIndex = Math.max(0, slots.findIndex((slot) => slot.id === aim.slotId));
  const icon = iconPoint(aim.token, slotIndex, slots.length);
  if (Math.hypot(world.x - icon.x, world.y - icon.y) <= icon.size * 0.65) {
    cancelAim();
    return;
  }

  const hit = tokenAt(world, aim.token);
  if (hit) lockTarget(hit, event);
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
/*  Сообщения сокета                            */
/* -------------------------------------------- */

async function onSocketMessage(data) {
  switch (data?.type) {
    // Снять/разбить слот чужого токена: выполняет ГМ (у игрока может не быть прав на этот токен)
    case "tokenSlotOp": {
      if (!game.users.activeGM?.isSelf) return;
      const doc = game.scenes.get(data.sceneId)?.tokens.get(data.tokenId);
      const slot = doc ? readSlots(doc).find((item) => item.id === data.slotId) : null;
      // По запросу трогаем только комбо и защиту
      if (!slot || (slot.type !== "combo" && slot.type !== "defense")) return;
      await patchSlot(doc, data.slotId, data.op === "break" ? BREAK : CLEAR);
      return;
    }

    // Запрос от инициатора: показываем окно выбора и отвечаем
    case "counterRequest": {
      if (data.userId !== game.user.id) return;
      const result = await promptCounterChoice(data);
      if (state.withdrawn.delete(data.requestId)) return;
      emitSocketMessage("counterResponse", { requestId: data.requestId, choice: result.choice, counter: result.counter ?? null });
      return;
    }

    // Ответ владельца цели
    case "counterResponse": {
      const pending = state.requests.get(data.requestId);
      if (!pending) return;
      state.requests.delete(data.requestId);
      const choice = ["clash", "counter"].includes(data.choice) ? data.choice : "cancel";
      pending.resolve({ choice, counter: data.counter ?? null });
      return;
    }

    // Урон по токену, на который у инициатора нет прав: наносит ГМ
    case "tokenDamage": {
      if (!game.users.activeGM?.isSelf) return;
      const actor = game.scenes.get(data.sceneId)?.tokens.get(data.tokenId)?.actor;
      const amount = Math.floor(Number(data.amount) || 0);
      if (actor && amount > 0 && amount <= 999) await actor.takeDamage(amount, String(data.label ?? ""));
      return;
    }

    // Инициатор отозвал запрос
    case "counterCancel": {
      const dialog = state.incoming.get(data.requestId);
      if (!dialog) return;
      state.withdrawn.add(data.requestId);
      dialog.close();
      return;
    }
  }
}

/* -------------------------------------------- */
/*  Регистрация                                 */
/* -------------------------------------------- */

export function registerTokenActions() {
  registerActionBridge({
    label: "Слот действия",
    isBusy: () => !!state.aim,
    // Слоты остаются видимыми, пока идёт прицеливание, есть выбранное действие или разбитый слот
    isActive: (token) => state.aim?.token === token
      || readSlots(token.document).some((slot) => slot.type || slot.broken),
    onIconClick: (token, slotIndex, event) => handleIconClick(token, slotIndex, event),
    getState: (token) => ({
      slots: readSlots(token.document).map((slot) => {
        const action = slotAction(token.document, slot);
        const aiming = state.aim?.token === token && state.aim.slotId === slot.id;
        return {
          overlay: action ? ACTIONS[action.type].overlay : null,
          broken: slot.broken,
          aiming,
          active: aiming || !!slot.type
        };
      })
    }),
    hint: (token, slotIndex) => {
      const slot = readSlots(token.document)[slotIndex];
      if (slot?.broken) return "Слот разбит · Alt+ЛКМ — восстановить";
      const main = slot?.type ? "ЛКМ — снять действие" : "ЛКМ — выбрать цель";
      return `${main} · Alt+ЛКМ — разбить · СКМ — добавить слот · Alt+СКМ — убрать слот`;
    }
  });

  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointerDown, { capture: true });
  window.addEventListener("pointerup", onPointerUp, { capture: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("blur", () => state.swallow.clear());

  Hooks.once("ready", () => game.socket?.on(SOCKET_NAMESPACE, onSocketMessage));

  Hooks.on("canvasReady", () => {
    state.aim = null;
    state.gfx = null;
    state.tickerOn = false;
    refreshMarks();
  });

  Hooks.on("canvasTearDown", () => {
    hideMenu();
    state.aim = null;
    state.clash = null;
    state.tickerOn = false;
    if (state.gfx && !state.gfx.destroyed) state.gfx.destroy();
    state.gfx = null;
  });

  // Слоты хранятся во флаге токена: любое изменение токенов пересчитывает стрелки и иконки
  Hooks.on("createToken", scheduleMarks);
  Hooks.on("deleteToken", scheduleMarks);
  Hooks.on("updateToken", scheduleMarks);

  // Токен сменил размер — иконки на нём нужно пересобрать под новый размер
  Hooks.on("refreshToken", (token, flags) => {
    if (flags?.refreshSize && token._flMarks) {
      token._flMarkSig = null;
      scheduleMarks();
    }
  });
}
