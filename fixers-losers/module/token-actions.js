/**
 * Действия токена.
 *
 * У выделенного токена над светом показывается пустой значок действия (EmptyAction). ЛКМ по нему —
 * от значка к курсору тянется пунктирная стрелка. Довести её до другого токена и нажать ЛКМ — стрелка
 * фиксируется на нём и предлагает три действия:
 *
 *   - Защита: поверх значка — SkillDefense, на защищаемом токене — крупная иконка Clashable_Guard;
 *   - Комбо: поверх значка — SPEED, на цели — крупная иконка Joint_Combo. Комбо-партнёры потом подтягиваются
 *     в окно столкновения как поддержка соответствующей стороны;
 *   - Столкновение: поверх значка — SkillAttack, открывается окно столкновения, в котором уже выбраны
 *     атакующий, защищающийся, их атаки и поддержка. Когда окно закрывается (столкновение закончено,
 *     прервано или закрыто), стрелка и значок очищаются автоматически.
 *
 * Повторный клик по значку снимает действие (стрелку, иконку поверх значка и иконку на цели).
 * Прицеливание отменяется ПКМ в любом месте экрана (или Esc).
 *
 * Выбранное действие хранится во флаге токена-источника (flags.<system>.action = { type, target }), поэтому
 * стрелку и иконки видят все. Незаконченное прицеливание — только у того, кто целится.
 */

import {
  canView, actionIconLayout, registerActionBridge, syncHud, clientToWorld, getView, getTexture
} from "./token-hud.js";

const ASSET_PATH = "systems/fixers-losers/assets";
const FLAG = "action";

/** Виды действий: подпись, иконка поверх значка, иконка на цели, цвет стрелки */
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
  /** Прицеливание: { token, locked, hover, menu } */
  aim: null,
  /** Окно столкновения, запущенное действием: { token, dialog } */
  clash: null,
  /** Слой со стрелками */
  gfx: null,
  tickerOn: false,
  /** Кнопки, отпускание которых нужно проглотить (их нажатие мы перехватили) */
  swallow: new Set(),
  suppressContextUntil: 0,
  pointer: { x: -1, y: -1 },
  marksQueued: false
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
/*  Данные действия (флаг токена)               */
/* -------------------------------------------- */

/** Действие токена: { type, target: TokenDocument } или null (если нет или цель пропала) */
function readAction(tokenDoc) {
  const data = tokenDoc?.getFlag?.(scope(), FLAG);
  if (!data || !ACTIONS[data.type]) return null;
  const target = tokenDoc.parent?.tokens?.get(data.target);
  return target ? { type: data.type, target } : null;
}

async function writeAction(token, type, target) {
  try {
    await token.document.setFlag(scope(), FLAG, { type, target: target.id });
    return true;
  } catch (error) {
    console.error("Fixers-Losers | Не удалось сохранить действие токена:", error);
    ui.notifications.warn("Не удалось сохранить действие токена.");
    return false;
  }
}

async function clearAction(token) {
  const doc = token?.document ?? token;
  if (!doc?.parent || !doc.getFlag?.(scope(), FLAG)) return;
  try {
    await doc.unsetFlag(scope(), FLAG);
  } catch (error) {
    console.error("Fixers-Losers | Не удалось снять действие токена:", error);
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

/** Точка значка действия над токеном (мировые координаты) и его размер */
function iconPoint(token) {
  const layout = actionIconLayout(token);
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

/** Стрелка между двумя токенами: от значка источника до границы цели */
function drawArrowBetween(g, source, target, color, time) {
  const icon = iconPoint(source);
  const c = centerOf(target);
  const dx = c.x - icon.x;
  const dy = c.y - icon.y;
  const len = Math.hypot(dx, dy) || 1;
  // начинаем чуть дальше значка, чтобы стрелка не лежала поверх него
  const from = { x: icon.x + (dx / len) * icon.size * 0.55, y: icon.y + (dy / len) * icon.size * 0.55 };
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
    const action = readAction(source.document);
    if (!action) continue;
    const target = action.target.object;
    if (!target || !source.visible || !target.visible) continue;
    drawArrowBetween(g, source, target, ACTIONS[action.type].color, time);
  }

  const aim = state.aim;
  if (!aim) return;

  if (aim.token.destroyed) {
    cancelAim();
    return;
  }

  if (aim.locked) {
    drawTokenHighlight(g, aim.locked, COLOR_LOCK, (Math.sin(time * 5) + 1) / 2);
    drawArrowBetween(g, aim.token, aim.locked, COLOR_LOCK, time);
    return;
  }

  const world = clientToWorld(state.pointer.x, state.pointer.y);
  if (!world) return;

  const hover = tokenAt(world, aim.token);
  aim.hover = hover;

  const icon = iconPoint(aim.token);
  const goal = hover ? centerOf(hover) : world;
  const dx = goal.x - icon.x;
  const dy = goal.y - icon.y;
  const len = Math.hypot(dx, dy) || 1;
  const from = { x: icon.x + (dx / len) * icon.size * 0.55, y: icon.y + (dy / len) * icon.size * 0.55 };

  if (hover) {
    drawTokenHighlight(g, hover, COLOR_LOCK, 0);
    drawArrow(g, from, edgePoint(from, hover), COLOR_LOCK, time);
  } else if (len > icon.size * 0.6) {
    drawArrow(g, from, world, COLOR_AIM, time);
  }
}

/** Тикер работает, только пока есть что рисовать (действия на сцене или прицеливание) */
function syncTicker() {
  const ticker = canvas?.app?.ticker;
  if (!ticker || !canvas.ready) return;

  const needed = !!state.aim || canvas.scene?.tokens?.some((doc) => !!doc.getFlag(scope(), FLAG));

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

  const cx = token.w / 2;
  const cy = token.h / 2;
  const size = Math.min(token.w, token.h) * (types.length > 1 ? 0.55 : 0.8);

  textures.forEach((texture, index) => {
    if (!texture) return;
    const sprite = new PIXI.Sprite(texture);
    sprite.anchor.set(0.5);
    sprite.scale.set(size / Math.max(texture.width, texture.height));
    sprite.alpha = 0.92;
    sprite.position.set(cx + (index - (types.length - 1) / 2) * size * 0.85, cy);
    box.addChild(sprite);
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
    const action = readAction(doc);
    if (!action || !ACTIONS[action.type].mark) continue;
    if (doc.hidden && !game.user.isGM) continue;
    const list = incoming.get(action.target.id) ?? [];
    list.push(action.type);
    incoming.set(action.target.id, list);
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

function startAim(token) {
  cancelAim();
  state.aim = { token, locked: null, hover: null, menu: null };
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
    ${Object.entries(ACTIONS).map(([type, cfg]) => `
      <button type="button" class="fl-action-menu-item" data-action="${type}">
        <img src="${cfg.overlay}" alt="" />
        <span>${escHtml(cfg.label)}</span>
      </button>`).join("")}
  `;
  el.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-action]");
    if (!button) return;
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
  const { token: source, locked: target } = aim;

  if (type === "attack") {
    hideMenu();
    const started = await startClash(source, target);
    if (started) cancelAim();
    else if (state.aim === aim) showMenu(state.pointer.x, state.pointer.y);
    return;
  }

  // Защита и комбо просто сохраняются: стрелка и иконки рисуются по флагу токена
  const saved = await writeAction(source, type, target);
  if (saved) cancelAim();
}

/* -------------------------------------------- */
/*  Клик по значку                              */
/* -------------------------------------------- */

function handleIconClick(token) {
  if (state.aim) return;

  const stored = token.document.getFlag(scope(), FLAG);
  if (stored) {
    // Идущее столкновение не обрываем: возвращаем его окно
    if (stored.type === "attack" && state.clash?.token === token && state.clash.dialog?.rendered) {
      state.clash.dialog.bringToTop?.();
      return;
    }
    clearAction(token);
    return;
  }

  startAim(token);
}

/* -------------------------------------------- */
/*  Столкновение                                */
/* -------------------------------------------- */

/** Токены с комбо, направленным на этот токен (комбо-партнёры) */
function comboPartners(token, exclude) {
  const list = [];
  for (const doc of canvas.scene.tokens) {
    if (doc.id === token.id || doc.id === exclude.id) continue;
    const action = readAction(doc);
    if (action?.type === "combo" && action.target.id === token.id && canView(doc.actor)) list.push(doc);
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

/** Запустить столкновение между токенами. Возвращает true, если окно открыто */
async function startClash(source, target) {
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

  // Столкновение закончено, прервано или закрыто — убираем стрелку и значок
  const onClose = () => {
    if (state.clash?.token === source) state.clash = null;
    if (source.document?.getFlag?.(scope(), FLAG)?.type === "attack") clearAction(source);
  };

  if (!(await writeAction(source, "attack", target))) return false;

  let dialog = null;
  if (setup.mode === "global" && ClashBroadcast) {
    dialog = ClashBroadcast.start(attacker, setup.attack, defender, { prefill, onClose });
  } else {
    dialog = new ClashDialog(attacker, setup.attack, defender, { onClose });
    prefill(dialog);
    dialog.render(true);
  }

  if (!dialog) {
    await clearAction(source);
    return false;
  }

  state.clash = { token: source, dialog };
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
  if (event.target?.closest?.(".fl-action-menu")) return;

  // Клики по интерфейсу (боковая панель, окна) работают как обычно
  if (event.target !== getView()) return;

  // Пока идёт прицеливание, ЛКМ по сцене не должна выделять токены и снимать выделение
  stop(event);
  state.swallow.add(0);

  const world = clientToWorld(event.clientX, event.clientY);
  if (!world) return;

  // Повторный клик по самому значку — отмена
  const icon = iconPoint(aim.token);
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
/*  Регистрация                                 */
/* -------------------------------------------- */

export function registerTokenActions() {
  registerActionBridge({
    label: "Действие",
    hint: "ЛКМ — выбрать цель",
    isBusy: () => !!state.aim,
    onIconClick: (token) => handleIconClick(token),
    getState: (token) => {
      const action = readAction(token.document);
      return {
        overlay: action ? ACTIONS[action.type].overlay : null,
        aiming: state.aim?.token === token
      };
    }
  });

  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("pointerdown", onPointerDown, { capture: true });
  window.addEventListener("pointerup", onPointerUp, { capture: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("blur", () => state.swallow.clear());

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

  // Действие хранится во флаге токена: любое изменение токенов пересчитывает стрелки и иконки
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
