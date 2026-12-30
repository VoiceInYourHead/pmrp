/**
 * Выбор атаки на токене.
 *
 * Владелец выделенного токена видит справа от слотов действий ряд своих атак (иконка атаки в рамке).
 * Атаку можно перетащить на сам токен: сначала появится окно «Приготовить атаку в… скрытую / открытую»,
 * после чего выбранная атака дублируется поверх токена. ЛКМ по ней (у выделенного токена) убирает выбор.
 *
 *   - открытая атака видна всем игрокам;
 *   - скрытая атака видна только тем, у кого есть права владельца на токен; остальные видят пустой слот
 *     со знаком вопроса (владелец при этом видит саму атаку с маленьким значком «?»);
 *   - при наведении на иконку атаки (в ряду или на токене) показывается подсказка в стиле панели информации:
 *     название, тип, урон, цена в Свете, монеты и триггеры.
 *
 * Выбор хранится во флаге токена (flags.<system>.chosenAttack = { itemId, hidden }).
 * В столкновении игра автоматически выставляет выбранную атаку как атаку этой стороны, а для комбо-партнёра
 * (ведомого) — как атаку помощи (см. token-actions.js, getChosenAttack).
 *
 * Иконки рисуются поверх токена отдельными контейнерами (ряд — только пока токен выделен), поэтому их не
 * перерисовывает HUD. Нажатия по ним перехватываются в фазе захвата, раньше обработчиков Foundry.
 */

import {
  canView, canEdit, actionSlotsLayout, getFrame, getTexture, getView, clientToWorld, isActionBusy
} from "./token-hud.js";
import { buildCoins, DEFAULT_ITEM_IMG, attackCardHtml, frameOf } from "./sheets/attacks.js";

const ASSET_PATH = "systems/fixers-losers/assets";
/** Нейтральная рамка: для скрытой атаки (у остальных — рамка по типу урона) */
const ICON_FRAME = `${ASSET_PATH}/ui_icons/attacks/Def1.png`;
/** Вопросительный знак для скрытой атаки */
const ICON_UNKNOWN = `${ASSET_PATH}/ui_icons/Event_Encounter_Icon.png`;
/** Иконка атаки без собственной картинки */
const ICON_FALLBACK = `${ASSET_PATH}/ui_icons/SkillAttack.png`;
const ICON_OPEN = `${ASSET_PATH}/ui_icons/SkillAttack.png`;

const FLAG = "chosenAttack";
const FLAG_SLOTS = "slots";

/**
 * Геометрия рамки Def1.png (px исходной картинки 396×396): центр видимого семиугольника,
 * его ширина, внешний контур и внутренний вырез (куда вставляется картинка атаки).
 */
const FR = { cx: 196.5, cy: 223, w: 308, tex: 396 };
const OUTER = [[128, 68], [266, 68], [350, 178], [318, 318], [196, 378], [72, 318], [43, 178]];
const INNER = [[143, 100], [257, 100], [327, 185], [300, 308], [197, 362], [95, 308], [70, 185]];

const COLOR_ORANGE = 0xff9829;
const COLOR_DARK = 0x120a08;
const COLOR_BRONZE = 0xb9733a;

const DRAG_THRESHOLD = 6;

const state = {
  /** Перетаскивание: { token, item, itemId, sx, sy, active, ghost, over } */
  drag: null,
  tip: null,
  tipKey: null,
  pointer: { x: -1, y: -1 },
  overCanvas: false,
  hoverFrame: 0,
  swallow: new Set(),
  suppressContextUntil: 0
};

const scope = () => game.system.id;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const inRect = (r, x, y) => !!r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[c]));
const br = (value) => esc(value).replace(/\n/g, "<br>");

const safeUrl = (path) => {
  try {
    return encodeURI(decodeURI(path));
  } catch {
    return encodeURI(path);
  }
};

const stop = (event) => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};

/* -------------------------------------------- */
/*  Данные                                      */
/* -------------------------------------------- */

const attacksOf = (actor) => (actor?.items?.filter?.((item) => item.type === "attack") ?? [])
  .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

/** Картинка атаки: своя или запасная (тогда вписывается целиком, а не заполняет рамку) */
export function iconOf(item) {
  const img = item?.img;
  const frame = frameOf(item?.system?.damageType);
  if (img && img !== DEFAULT_ITEM_IMG) return { path: img, contain: false, frame };
  return { path: ICON_FALLBACK, contain: true, frame };
}

/**
 * Выбор атаки на токене: { itemId, item, hidden } или null.
 * Владелец токена проверяется на устаревший выбор (атака удалена); остальным скрытая атака
 * показывается знаком вопроса, даже если предмет им недоступен.
 */
function resolveChoice(doc) {
  const raw = doc?.getFlag?.(scope(), FLAG);
  if (!raw?.itemId) return null;

  const item = doc.actor?.items?.get(raw.itemId) ?? null;
  if (item && item.type !== "attack") return null;

  // Скрытая атака прячется только от невладельцев токена без игроков-владельцев (то есть от игроков — в сторону НПС).
  // Выбранные атаки токенов игроков видны всем, даже если приготовлены «скрыто».
  const concealed = !!raw.hidden && !canEdit(doc.actor) && !doc.actor?.hasPlayerOwner;
  if (!item && (canEdit(doc.actor) || !concealed)) return null;

  return { itemId: raw.itemId, item, hidden: !!raw.hidden, concealed };
}

/**
 * Атака, выбранная на токене, — для столкновения и комбо. Скрытость значения не имеет: игра подставляет её сама.
 * @param {Token|TokenDocument} target
 * @returns {Item|null}
 */
export function getChosenAttack(target) {
  const doc = target?.document ?? target;
  return resolveChoice(doc)?.item ?? null;
}

async function setChoice(doc, item, hidden) {
  try {
    await doc.update({ [`flags.${scope()}.${FLAG}`]: { itemId: item.id, hidden: !!hidden } });
  } catch (error) {
    console.error("Fixers-Losers | Не удалось сохранить выбранную атаку:", error);
    ui.notifications.warn("Не удалось сохранить выбранную атаку токена.");
  }
}

async function clearChoice(doc) {
  try {
    await doc.update({ [`flags.${scope()}.-=${FLAG}`]: null });
  } catch (error) {
    console.error("Fixers-Losers | Не удалось убрать выбранную атаку:", error);
  }
}

/* -------------------------------------------- */
/*  Иконка атаки на канве (PIXI)                */
/* -------------------------------------------- */

/**
 * Иконка атаки: тёмная подложка, картинка в вырезе рамки и сама рамка поверх. Центр контейнера — центр рамки.
 * @param {object} options
 * @param {PIXI.Texture|null} options.image   Картинка атаки
 * @param {PIXI.Texture|null} options.frame   Текстура рамки
 * @param {number} options.size               Ширина рамки на экране
 * @param {boolean} [options.contain]         Вписать картинку целиком (иначе — заполнить вырез)
 * @param {boolean} [options.glow]            Оранжевое свечение (выбранная атака)
 * @param {PIXI.Texture|null} [options.badge] Маленький значок в углу (скрытая атака у владельца)
 */
function buildIcon({ image, frame, size, contain = false, glow = false, badge = null }) {
  const box = new PIXI.Container();
  box.eventMode = "none";
  const k = size / FR.w;
  const local = ([x, y]) => [(x - FR.cx) * k, (y - FR.cy) * k];
  const flat = (pts) => pts.flatMap(local);

  if (glow && frame) {
    const halo = new PIXI.Sprite(frame);
    halo.anchor.set(FR.cx / FR.tex, FR.cy / FR.tex);
    halo.scale.set(k * 1.2 * FR.tex / frame.width);
    halo.tint = COLOR_ORANGE;
    halo.alpha = 0.7;
    box.addChild(halo);
  }

  const back = new PIXI.Graphics();
  back.beginFill(COLOR_DARK, 0.94).drawPolygon(flat(OUTER)).endFill();
  box.addChild(back);

  if (image && image.width > 0 && image.height > 0) {
    const inner = flat(INNER);
    const xs = inner.filter((_, i) => i % 2 === 0);
    const ys = inner.filter((_, i) => i % 2 === 1);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const bw = maxX - minX;
    const bh = maxY - minY;

    const sprite = new PIXI.Sprite(image);
    sprite.anchor.set(0.5);
    const fit = contain
      ? Math.min(bw / image.width, bh / image.height) * 0.84
      : Math.max(bw / image.width, bh / image.height);
    sprite.scale.set(fit);
    sprite.position.set((minX + maxX) / 2, (minY + maxY) / 2);

    const mask = new PIXI.Graphics();
    mask.beginFill(0xffffff).drawPolygon(inner).endFill();
    sprite.mask = mask;
    box.addChild(sprite, mask);
  }

  if (frame) {
    const ring = new PIXI.Sprite(frame);
    ring.anchor.set(FR.cx / FR.tex, FR.cy / FR.tex);
    ring.scale.set(k * FR.tex / frame.width);
    box.addChild(ring);
  }

  if (badge) {
    const r = size * 0.2;
    const bx = size * 0.34;
    const by = size * 0.34;
    const disc = new PIXI.Graphics();
    disc.lineStyle(Math.max(1.5, size * 0.03), COLOR_BRONZE, 1).beginFill(COLOR_DARK, 0.96).drawCircle(bx, by, r).endFill();
    box.addChild(disc);
    const mark = new PIXI.Sprite(badge);
    mark.anchor.set(0.5);
    mark.scale.set((r * 1.5) / Math.max(badge.width, badge.height));
    mark.position.set(bx, by);
    box.addChild(mark);
  }

  return box;
}

/** Как рисуется выбранная на токене атака для этого зрителя */
function lookOfChoice(choice, owner) {
  if (choice.concealed) return { path: ICON_UNKNOWN, contain: true, hiddenFromMe: true };
  return { ...iconOf(choice.item), badge: choice.hidden };
}

function clearToken(token) {
  for (const key of ["_flAtkPlaced", "_flAtkRow", "_flAtkDropFx"]) {
    if (token[key] && !token[key].destroyed) token[key].destroy({ children: true });
    token[key] = null;
  }
  token._flAtkRects = null;
}

/** Пересобрать иконки атак токена: выбранная атака на токене (для всех) и ряд атак (владельцу выделенного токена) */
async function rebuild(token) {
  if (!token || token.destroyed) return;
  const seq = (token._flAtkSeq = (token._flAtkSeq ?? 0) + 1);

  const actor = token.actor;
  const viewable = canView(actor);
  const owner = viewable && canEdit(actor);
  const choice = viewable ? resolveChoice(token.document) : null;
  const wantRow = viewable && (!!token._flInfo || !!token._flAtkDrag);
  const attacks = wantRow ? attacksOf(actor) : [];

  const placedLook = choice ? lookOfChoice(choice, owner) : null;
  const rowLooks = new Map(attacks.map((item) => [item.id, iconOf(item)]));

  const paths = new Set();
  if (placedLook || attacks.length) {
    paths.add(ICON_FRAME);
    paths.add(ICON_UNKNOWN);
  }
  for (const look of [placedLook, ...rowLooks.values()]) {
    if (!look) continue;
    paths.add(look.path);
    if (look.frame) paths.add(look.frame);
  }

  const textures = new Map();
  await Promise.all([...paths].map(async (path) => textures.set(path, await getTexture(path))));

  // За время загрузки токен мог исчезнуть или перерисоваться заново
  if (token.destroyed || token._flAtkSeq !== seq) return;

  // Дальше без ожиданий: старые иконки заменяются новыми разом
  const dropFx = token._flAtkDrag?.over;
  clearToken(token);
  if (!paths.size) return;

  const unknownTex = textures.get(ICON_UNKNOWN);
  const rects = { row: [], placed: null };
  const frame = getFrame(token);
  const gap = Math.max(3, Math.round(frame.width * 0.025));

  // Выбранная атака поверх токена
  if (placedLook) {
    const size = Math.round(clamp(frame.width * 0.45, 34, 150));
    const cx = frame.left + frame.width / 2;
    const cy = frame.top + frame.height * 0.42;

    const box = new PIXI.Container();
    box.eventMode = "none";
    box.zIndex = 920;
    box.position.set(cx, cy);
    box.addChild(buildIcon({
      image: textures.get(placedLook.path),
      frame: textures.get(placedLook.frame ?? ICON_FRAME),
      size,
      contain: placedLook.contain,
      badge: placedLook.badge ? unknownTex : null
    }));
    token.addChild(box);
    token._flAtkPlaced = box;
    rects.placed = { x: cx - size / 2, y: cy - size / 2, w: size, h: size };
  }

  // Ряд атак справа от слотов действий (на их высоте)
  if (attacks.length) {
    const rawSlots = token.document.getFlag(scope(), FLAG_SLOTS);
    const slotCount = Array.isArray(rawSlots) && rawSlots.length ? rawSlots.length : 1;
    const layouts = actionSlotsLayout(token, slotCount);
    const first = layouts[0];
    const last = layouts[layouts.length - 1];

    const baseSize = first.size;
    const avail = Math.max(frame.width * 2.1, baseSize * 3.6);
    const size = Math.round(clamp(avail / (attacks.length * 1.12), 24, baseSize));
    const step = size * 1.12;
    const startX = Math.max(frame.right + gap * 1.5, last.x + last.size + gap * 2.5);
    const cy = first.cy;

    const row = new PIXI.Container();
    row.eventMode = "none";
    row.zIndex = 1002;

    attacks.forEach((item, index) => {
      const look = rowLooks.get(item.id);
      const cx = startX + size / 2 + index * step;
      const icon = buildIcon({
        image: textures.get(look.path),
        frame: textures.get(look.frame),
        size,
        contain: look.contain,
        glow: !choice?.concealed && choice?.itemId === item.id
      });
      icon.position.set(cx, cy);
      if (token._flAtkDrag?.active && token._flAtkDrag.itemId === item.id) icon.alpha = 0.4;
      row.addChild(icon);
      rects.row.push({ itemId: item.id, item, x: cx - size / 2, y: cy - size / 2, w: size, h: size, box: icon });
    });

    token.addChild(row);
    token._flAtkRow = row;
  }

  token._flAtkRects = rects;
  if (dropFx) setDropHighlight(token, true);
}

/** Перерисовать иконки атак токена (вызывается при открытии и закрытии панели информации) */
export const refreshTokenAttacks = (token) => rebuild(token);

const rebuildAll = () => {
  if (!canvas?.ready || !canvas.tokens) return;
  for (const token of canvas.tokens.placeables) rebuild(token);
};

function rebuildActorTokens(actor) {
  if (!actor || !canvas?.ready || !canvas.tokens) return;
  for (const token of canvas.tokens.placeables) {
    if (token.actor?.id === actor.id) rebuild(token);
  }
}

/* -------------------------------------------- */
/*  Иконка атаки в DOM (подсказки, окно, «призрак») */
/* -------------------------------------------- */

export function domIcon(look, size) {
  return `<span class="fl-atk-ico${look.contain ? " contain" : ""}" style="--s:${size}px">`
    + `<i class="bg"></i><img class="pic" src="${esc(safeUrl(look.path))}" alt="">`
    + `<img class="fr" src="${esc(safeUrl(look.frame ?? ICON_FRAME))}" alt=""></span>`;
}

/* -------------------------------------------- */
/*  Подсказка                                   */
/* -------------------------------------------- */

export function attackTipHtml(item, hint, { brief = false } = {}) {
  const cfg = CONFIG.FIXERSLOSERS;
  const system = item.system ?? {};
  const type = ["slash", "pierce", "blunt"].includes(system.damageType) ? system.damageType : "attack";
  const typeLabel = cfg.damageTypes?.[system.damageType] ?? "";
  const cost = system.calculatedCost ?? system.light ?? 0;
  const coins = buildCoins(system.coins).map((color) => cfg.coinImg(color)).join("");
  const description = brief ? "" : String(system.description ?? "").trim();
  const triggers = !brief && Array.isArray(system.triggers) ? system.triggers : [];

  const triggerHtml = triggers.map((trigger) => {
    const lines = [];
    if (String(trigger?.condition ?? "").trim()) lines.push(`<p><b class="cond">Условие:</b> ${br(trigger.condition)}</p>`);
    if (String(trigger?.effect ?? "").trim()) lines.push(`<p><b class="eff">Эффект:</b> ${br(trigger.effect)}</p>`);
    const price = Math.max(0, Math.floor(Number(trigger?.cost) || 0));
    return `<div class="fl-atk-tip-trigger">
      <div class="fl-atk-tip-trname"><span class="n">${esc(trigger?.name || "Триггер")}</span><span class="c">${price}</span></div>
      ${lines.length ? `<div class="fl-atk-tip-trdesc">${lines.join("")}</div>` : ""}
    </div>`;
  }).join("");

  return `
    <div class="fl-atk-tip-head t-${type}"><span class="fl-atk-tip-name">${esc(item.name)}</span></div>
    <div class="fl-atk-tip-hero">
      ${domIcon(iconOf(item), 62)}
      <div>
        ${coins ? `<div class="fl-atk-tip-coins">${coins}</div>` : ""}
        <div class="fl-atk-tip-stats">
          <span class="fl-atk-tip-type" title="${esc(typeLabel)}">${cfg.uiIcon(type)}</span>
          <span class="fl-atk-tip-stat dmg" title="Урон"><b>${esc(system.damage ?? 0)}</b>${cfg.uiIcon("healthDamage")}</span>
          <span class="fl-atk-tip-stat" title="Цена в Свете"><b>${esc(cost)}</b>${cfg.uiIcon("light")}</span>
        </div>
      </div>
    </div>
    ${description ? `<div class="fl-atk-tip-desc">${br(description)}</div>` : ""}
    ${triggerHtml ? `<div class="fl-atk-tip-triggers">${triggerHtml}</div>` : ""}
    ${hint ? `<div class="fl-atk-tip-hint">${esc(hint)}</div>` : ""}`;
}

const concealedTipHtml = () => `
  <div class="fl-atk-tip-head"><span class="fl-atk-tip-name">Скрытая атака</span></div>
  <div class="fl-atk-tip-desc">Владелец токена приготовил атаку скрытно.</div>`;

function worldToClient(x, y) {
  const view = getView();
  const rect = view.getBoundingClientRect();
  const point = canvas.stage.toGlobal(new PIXI.Point(x, y));
  return {
    x: rect.left + point.x * (rect.width / canvas.app.screen.width),
    y: rect.top + point.y * (rect.height / canvas.app.screen.height)
  };
}

/** Прямоугольник области токена в координатах окна браузера */
function clientRectOf(token, local) {
  const a = worldToClient(token.x + local.x, token.y + local.y);
  const b = worldToClient(token.x + local.x + local.w, token.y + local.y + local.h);
  return { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
}

function showTip(html, anchor, key, card = false) {
  if (!state.tip) {
    state.tip = document.createElement("div");
    document.body.appendChild(state.tip);
  }
  const el = state.tip;
  // Атака показывается той же карточкой, что и на листе
  el.className = card ? "fl-tip fl-tip-attack fl-tip-token" : "fl-atk-tip";
  el.innerHTML = html;
  el.style.display = "block";
  state.tipKey = key;

  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = anchor.right + 8;
  if (left + w > window.innerWidth - 8) left = anchor.left - w - 8;
  left = clamp(left, 8, Math.max(8, window.innerWidth - w - 8));
  const top = clamp(anchor.top, 8, Math.max(8, window.innerHeight - h - 8));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  void el.offsetWidth; // чтобы появление было плавным
  el.classList.add("visible");
}

function hideTip() {
  clearTimeout(state.tipTimer);
  state.pendingKey = null;
  state.tipKey = null;
  state.tip?.classList.remove("visible");
}

/* -------------------------------------------- */
/*  Попадание курсора                           */
/* -------------------------------------------- */

/** Иконка атаки под курсором: ряд атак выделенного токена или выбранная атака на токене */
function hitAt(clientX, clientY) {
  if (!canvas?.ready || !canvas.tokens) return null;
  const world = clientToWorld(clientX, clientY);
  if (!world) return null;

  const tokens = canvas.tokens.placeables.filter((token) => token._flAtkRects && (token.visible || token._flInfo));

  for (const token of tokens) {
    const lx = world.x - token.x;
    const ly = world.y - token.y;
    const cell = token._flAtkRects.row.find((entry) => inRect(entry, lx, ly));
    if (cell) return { kind: "row", token, cell };
  }

  for (const token of tokens) {
    const placed = token._flAtkRects.placed;
    if (placed && inRect(placed, world.x - token.x, world.y - token.y)) return { kind: "placed", token, cell: placed };
  }
  return null;
}

/** Находится ли курсор над самим токеном (место для сброса атаки) */
function overToken(token, clientX, clientY) {
  const world = clientToWorld(clientX, clientY);
  if (!world || token.destroyed) return false;
  const frame = getFrame(token);
  const pad = Math.max(4, Math.round(frame.width * 0.03));
  return inRect({
    x: token.x + frame.left - pad, y: token.y + frame.top - pad,
    w: frame.width + pad * 2, h: frame.height + pad * 2
  }, world.x, world.y);
}

function updateHover() {
  state.hoverFrame = 0;
  if (state.drag?.active || !state.overCanvas) return hideTip();

  const hit = hitAt(state.pointer.x, state.pointer.y);
  if (!hit) return hideTip();

  const { token, cell, kind } = hit;
  const owner = canEdit(token.actor);

  let html;
  let key;
  let card = true;
  if (kind === "row") {
    const item = cell.item ?? token.actor?.items?.get(cell.itemId);
    if (!item) return hideTip();
    key = `row:${token.id}:${item.id}`;
    html = attackCardHtml(item, { hint: canEdit(token.actor) ? "Перетащите на токен, чтобы приготовить атаку" : "" });
  } else {
    const choice = resolveChoice(token.document);
    if (!choice) return hideTip();
    if (choice.concealed) {
      key = `placed:${token.id}:hidden`;
      html = concealedTipHtml();
      card = false;
    } else if (choice.item) {
      key = `placed:${token.id}:${choice.item.id}`;
      html = attackCardHtml(choice.item, { hint: owner && token.controlled ? "ЛКМ — убрать атаку" : "" });
    } else {
      return hideTip();
    }
  }

  if (state.tipKey === key || state.pendingKey === key) return;
  // Появление с задержкой; прежняя подсказка тем временем гаснет
  hideTip();
  state.pendingKey = key;
  state.tipTimer = setTimeout(() => {
    state.pendingKey = null;
    if (!token.destroyed) showTip(html, clientRectOf(token, cell), key, card);
  }, 350);
}

/* -------------------------------------------- */
/*  Окно «скрытая / открытая»                   */
/* -------------------------------------------- */

/**
 * Спросить, в каком виде приготовить атаку.
 * @returns {Promise<"hidden"|"open"|null>}  null — отмена
 */
function askVisibility(item) {
  document.querySelector(".fl-atk-vis-overlay")?.remove();

  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "fl-atk-vis-overlay";
    overlay.innerHTML = `
      <div class="fl-atk-vis" role="dialog" aria-modal="true">
        <header class="fl-atk-vis-head">
          <span class="fl-atk-vis-title">Приготовить атаку в…</span>
          <button type="button" class="fl-atk-vis-x" title="Отмена"><i class="fa-solid fa-xmark"></i></button>
        </header>
        <div class="fl-atk-vis-pick">${domIcon(iconOf(item), 52)}<span>${esc(item.name)}</span></div>
        <div class="fl-atk-vis-opts">
          <button type="button" class="fl-atk-vis-opt" data-v="hidden">
            <span class="fl-atk-vis-optt"><img src="${esc(safeUrl(ICON_UNKNOWN))}" alt="">…скрытую</span>
            <small>никто, кроме тебя, не будет знать, что ты выбрал</small>
          </button>
          <button type="button" class="fl-atk-vis-opt" data-v="open">
            <span class="fl-atk-vis-optt"><img src="${esc(safeUrl(ICON_OPEN))}" alt="">…открытую</span>
            <small>все будут видеть выбранную атаку</small>
          </button>
        </div>
      </div>`;

    const onKey = (event) => {
      if (event.key !== "Escape") return;
      stop(event);
      done(null);
    };
    const done = (value) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay || event.target.closest(".fl-atk-vis-x")) return done(null);
      const button = event.target.closest("[data-v]");
      if (button) done(button.dataset.v);
    });
    // Колесо и контекстное меню не должны доходить до сцены
    overlay.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });
    overlay.addEventListener("contextmenu", (event) => event.preventDefault());

    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
  });
}

/* -------------------------------------------- */
/*  Перетаскивание атаки на токен               */
/* -------------------------------------------- */

function setDropHighlight(token, on) {
  if (!token || token.destroyed) return;
  if (!on) {
    if (token._flAtkDropFx && !token._flAtkDropFx.destroyed) token._flAtkDropFx.destroy();
    token._flAtkDropFx = null;
    return;
  }
  if (token._flAtkDropFx && !token._flAtkDropFx.destroyed) return;

  const frame = getFrame(token);
  const g = new PIXI.Graphics();
  g.eventMode = "none";
  g.zIndex = 1010;
  g.lineStyle(3, COLOR_ORANGE, 0.95).beginFill(COLOR_ORANGE, 0.1)
    .drawRoundedRect(frame.left, frame.top, frame.width, frame.height, 8).endFill();
  token.addChild(g);
  token._flAtkDropFx = g;
}

/** Сброс атаки на значок слота действия обрабатывает token-actions.js */
let slotDrop = null;
export const registerSlotDrop = (handler) => { slotDrop = handler; };

function beginDrag(hit, event) {
  const item = hit.token.actor?.items?.get(hit.cell.itemId);
  if (!item) return;

  state.drag = {
    token: hit.token, item, itemId: item.id,
    sx: event.clientX, sy: event.clientY, active: false, ghost: null, over: false
  };
  // Пока тянем, ряд не должен пропасть, даже если токен перестал быть выделенным
  hit.token._flAtkDrag = state.drag;
  hideTip();
}

function activateDrag(drag) {
  drag.active = true;
  const ghost = document.createElement("div");
  ghost.className = "fl-atk-ghost";
  ghost.innerHTML = domIcon(iconOf(drag.item), 84);
  document.body.appendChild(ghost);
  drag.ghost = ghost;

  const cell = drag.token._flAtkRects?.row.find((entry) => entry.itemId === drag.itemId);
  if (cell?.box && !cell.box.destroyed) cell.box.alpha = 0.4;
}

function moveDrag(event) {
  const drag = state.drag;
  if (!drag) return;

  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) < DRAG_THRESHOLD) return;
    activateDrag(drag);
  }

  drag.ghost.style.left = `${event.clientX}px`;
  drag.ghost.style.top = `${event.clientY}px`;

  const onSlot = state.overCanvas && !!slotDrop?.over(drag.token, event.clientX, event.clientY);
  drag.slotPoint = onSlot ? { x: event.clientX, y: event.clientY } : null;
  const over = onSlot || (state.overCanvas && overToken(drag.token, event.clientX, event.clientY));
  if (over !== drag.over) {
    drag.over = over;
    drag.ghost.classList.toggle("drop-ok", over);
    setDropHighlight(drag.token, over);
  }
}

/** Закончить перетаскивание. Возвращает true, если атаку сбросили на токен */
function finishDrag(drop) {
  const drag = state.drag;
  if (!drag) return false;
  state.drag = null;

  const { token } = drag;
  token._flAtkDrag = null;
  drag.ghost?.remove();
  setDropHighlight(token, false);

  const dropped = !!drop && drag.active && drag.over;
  // Ряд возвращается к обычному виду (или исчезает, если токен уже не выделен)
  rebuild(token);

  if (dropped && drag.slotPoint) slotDrop.drop(token, drag.item, drag.slotPoint.x, drag.slotPoint.y);
  else if (dropped) placeAttack(token, drag.item);
  return dropped;
}

async function placeAttack(token, item) {
  const visibility = await askVisibility(item);
  if (!visibility || token.destroyed) return;
  await setChoice(token.document, item, visibility === "hidden");
}

/* -------------------------------------------- */
/*  События мыши и клавиатуры                   */
/* -------------------------------------------- */

function onPointerDown(event) {
  state.pointer.x = event.clientX;
  state.pointer.y = event.clientY;

  // ПКМ во время перетаскивания отменяет его
  if (state.drag && event.button === 2) {
    finishDrag(false);
    state.suppressContextUntil = performance.now() + 500;
    state.swallow.add(2);
    stop(event);
    return;
  }

  if (event.button !== 0 || state.drag) return;
  const view = getView();
  if (!view || event.target !== view) return;
  if (isActionBusy()) return;

  const hit = hitAt(event.clientX, event.clientY);
  if (!hit) return;

  if (hit.kind === "row") {
    stop(event);
    state.swallow.add(0);
    // Чужую атаку можно только посмотреть, не перетащить
    if (canEdit(hit.token.actor)) beginDrag(hit, event);
    return;
  }

  // Выбранная атака на токене: одиночный клик владельца по выделенному токену убирает её.
  // Событие не перехватывается: токен по-прежнему выделяется, таскается и открывает панель двойным кликом.
  // Снятие выполняется при отпускании с небольшой задержкой и отменяется вторым кликом.
  clearTimeout(state.clearTimer);
  state.clearTimer = null;
  if (!canEdit(hit.token.actor) || !hit.token.controlled) return;
  state.pendingClear = { token: hit.token, x: event.clientX, y: event.clientY };
}

function onPointerUp(event) {
  if (state.drag && event.button === 0) finishDrag(true);

  const pending = state.pendingClear;
  if (pending && event.button === 0) {
    state.pendingClear = null;
    const still = Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < DRAG_THRESHOLD;
    if (still && !pending.token.destroyed && hitAt(event.clientX, event.clientY)?.token === pending.token) {
      state.clearTimer = setTimeout(() => {
        state.clearTimer = null;
        if (!pending.token.destroyed) {
          hideTip();
          clearChoice(pending.token.document);
        }
      }, 300);
    }
  }

  if (!state.swallow.has(event.button)) return;
  state.swallow.delete(event.button);
  stop(event);
}

function onPointerMove(event) {
  state.pointer.x = event.clientX;
  state.pointer.y = event.clientY;
  const view = getView();
  state.overCanvas = !!view && event.target === view;

  if (state.drag) {
    moveDrag(event);
    return;
  }

  if (state.hoverFrame) return;
  state.hoverFrame = requestAnimationFrame(updateHover);
}

function onContextMenu(event) {
  if (performance.now() < state.suppressContextUntil && event.target === getView()) stop(event);
}

function onKeyDown(event) {
  if (event.key !== "Escape" || !state.drag) return;
  stop(event);
  finishDrag(false);
}

/** Колесо над значком атаки прокручивает длинные триггеры карточки, а не масштабирует сцену */
function onWheel(event) {
  if (!state.tipKey || event.target !== getView()) return;
  const body = state.tip?.querySelector(".fl-atkcard-triggers");
  if (!body || body.scrollHeight <= body.clientHeight + 1) return;
  stop(event);
  body.scrollTop += event.deltaY;
}

/* -------------------------------------------- */
/*  Регистрация                                 */
/* -------------------------------------------- */

export function registerTokenAttacks() {
  window.addEventListener("wheel", onWheel, { capture: true, passive: false });
  window.addEventListener("pointerdown", onPointerDown, { capture: true });
  window.addEventListener("pointerup", onPointerUp, { capture: true });
  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("keydown", onKeyDown, { capture: true });
  window.addEventListener("blur", () => {
    state.swallow.clear();
    if (state.drag) finishDrag(false);
  });

  Hooks.on("canvasReady", () => rebuildAll());
  Hooks.on("canvasTearDown", () => {
    if (state.drag) finishDrag(false);
    hideTip();
  });
  Hooks.on("canvasPan", () => hideTip());

  // Ряд атак — только у выделенного токена; выбор и слоты хранятся во флагах токена
  Hooks.on("controlToken", (token) => {
    hideTip();
    rebuild(token);
  });
  Hooks.on("drawToken", (token) => rebuild(token));
  Hooks.on("createToken", (doc) => rebuild(doc.object));
  Hooks.on("updateToken", (doc) => {
    hideTip();
    rebuild(doc.object);
  });
  Hooks.on("refreshToken", (token, flags) => {
    if (flags?.refreshSize || flags?.refreshMesh) rebuild(token);
  });

  // Атаки актёра изменились (картинка, название, добавление, удаление)
  const onItem = (item) => {
    if (item.type !== "attack") return;
    rebuildActorTokens(item.parent);
  };
  Hooks.on("createItem", onItem);
  Hooks.on("updateItem", onItem);
  Hooks.on("deleteItem", (item) => {
    if (item.type !== "attack") return;

    // Удалённая атака больше не может быть выбрана: владелец токена снимает выбор
    for (const doc of canvas?.scene?.tokens ?? []) {
      if (doc.getFlag(scope(), FLAG)?.itemId !== item.id || !doc.isOwner) continue;
      if (doc.actor?.items?.get(item.id)) continue;
      clearChoice(doc);
    }
    rebuildActorTokens(item.parent);
  });
}
