/**
 * HUD над токеном при наведении мыши — в стиле боевого интерфейса Limbus Company.
 *
 * HUD «обволакивает» персонажа, как у юнитов в бою, а не замыкает его досками сверху и снизу:
 *   - «Свет» — шестиугольники дугой над головой;
 *   - рамка токена — угловые скобки;
 *   - у ног — восьмиугольная платформа с красным ободком:
 *       слева от неё крупное красное число суммарного здоровья,
 *       справа круглый значок разума: синий в плюсе, красный в минусе (только у персонажей);
 *   - вдоль низа платформы — цельная линия здоровья, засечки отделяют полоски;
 *   - ниже — ряд иконок: травмы, истощение, статус-эффекты, число слева от иконки
 *     (показываются только если количество больше 0).
 *
 * HUD перерисовывается при любом изменении актёра, пока курсор на токене или токен выделен.
 *
 * HUD видят все игроки (права на лист для этого не нужны), а вот править значения может только владелец:
 * ЛКМ по ресурсу (свет, здоровье, разум, травмы, истощение, статус-эффект) увеличивает его на 1,
 * ПКМ — уменьшает на 1; с зажатым Alt — на 5 вместо 1.
 * Лимиты ресурсов (макс. свет, полоски здоровья, пределы разума) правятся только на листе.
 */

import { TRAUMA_SLOTS, EXHAUSTION_SLOTS } from "./sheets/resources.js";

const ASSET_PATH = "systems/fixers-losers/assets";
const DEFAULT_STATUS_ICON = `${ASSET_PATH}/ui_icons/CoinNegativeIcon.png`;
const ICON_TRAUMA = `${ASSET_PATH}/effects/Crippling_Injury.png`;
const ICON_EXHAUSTION = `${ASSET_PATH}/effects/Stressed.png`;
const ICON_EMPTY_ACTION = `${ASSET_PATH}/ui_icons/EmptyAction.png`;
const ICON_STAGGER_ACTION = `${ASSET_PATH}/ui_icons/StaggerAction.png`;

/**
 * Мост к модулю действий токена (token-actions.js): слоты действий над светом.
 * {
 *   isBusy(): boolean,
 *   isActive(token): boolean,
 *   onIconClick(token, slotIndex, event): void,
 *   getState(token): { slots: [{ overlay, broken, aiming, active }] },
 *   label: string,
 *   hint(token, slotIndex): string
 * }
 */
let actionBridge = null;
export function registerActionBridge(bridge) {
  actionBridge = bridge;
}

/** Идёт ли сейчас прицеливание действия (клики по канве тогда обрабатывает token-actions.js) */
export const isActionBusy = () => !!actionBridge?.isBusy?.();

const COLOR_LIGHT = 0xffc90e;
const COLOR_LIGHT_HI = 0xfff3a0;
const COLOR_HEALTH = 0xd32f2f;
const COLOR_HEALTH_BG = 0x2a0f0f;
const COLOR_BRONZE = 0xb9733a;
const COLOR_RIM = 0xd0452a;
const COLOR_DARK = 0x120a08;
const COLOR_ORANGE = 0xff9829;
const COLOR_CREAM = 0xf3dcb2;
const HUD_FONT = "Limbus Condensed, Oswald, Roboto Condensed, Arial Narrow, sans-serif";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/* -------------------------------------------- */
/*  Вспомогательные функции                     */
/* -------------------------------------------- */

const textureCache = new Map();

export async function getTexture(path) {
  if (!path) return null;
  if (textureCache.has(path)) return textureCache.get(path);

  const load = foundry.canvas?.loadTexture ?? globalThis.loadTexture;
  let texture = null;
  try {
    texture = await load(encodeURI(decodeURI(path)));
  } catch (error) {
    console.warn(`Fixers-Losers | Не удалось загрузить иконку ${path}`, error);
  }

  textureCache.set(path, texture);
  return texture;
}

function makeText(content, size, fill = 0xffffff) {
  const TextClass = foundry.canvas?.containers?.PreciseText ?? globalThis.PreciseText ?? PIXI.Text;
  const style = CONFIG.canvasTextStyle.clone();
  style.fontFamily = HUD_FONT;
  style.fontSize = size;
  style.fill = fill;
  style.stroke = 0x000000;
  style.strokeThickness = Math.max(2, Math.round(size / 5));
  style.fontWeight = "bold";
  style.dropShadow = false;
  style.wordWrap = false;
  style.lineJoin = "round";
  return new TextClass(String(content), style);
}

function makeSprite(texture, size) {
  const sprite = new PIXI.Sprite(texture);
  sprite.width = size;
  sprite.height = size;
  return sprite;
}

/** Показывается ли у этого актёра HUD: всем пользователям, независимо от прав на лист */
export function canView(actor) {
  return !!actor && ["character", "npc"].includes(actor.type);
}

/** Можно ли править значения прямо на токене: только владельцу актёра (и ГМ) */
export function canEdit(actor) {
  return canView(actor) && !!actor.isOwner;
}

/**
 * Положения слотов действий над токеном (локальные координаты токена): ряд над дугой света,
 * а если света нет — над рамкой. Считается по данным токена, поэтому не зависит от того, нарисован ли HUD.
 * Если слотов много, значки уменьшаются, чтобы ряд не был слишком широким.
 * @param {Token} token
 * @param {number} [count=1]  Количество слотов
 * @returns {{x:number,y:number,size:number,cx:number,cy:number}[]}
 */
export function actionSlotsLayout(token, count = 1) {
  const frame = getFrame(token);
  const w = frame.width;
  const gap = Math.max(3, Math.round(w * 0.025));
  const light = clamp(Number(token.actor?.system?.light?.max) || 0, 0, 10);

  let top = frame.top - gap;
  if (light > 0) {
    const r = Math.min(Math.max(w * 0.075, 7), (w * 1.0) / (light * 2.15));
    const apexY = (frame.top - gap) - r * 1.15 - r * 1.5;
    top = apexY - r * 1.14;
  }

  const n = Math.max(1, count);
  const baseSize = Math.round(clamp(w * 0.32, 38, 72));
  const maxRow = Math.max(w * 1.4, baseSize);
  const size = n === 1 ? baseSize : Math.round(Math.max(22, Math.min(baseSize, (maxRow - (n - 1) * baseSize * 0.12) / n)));
  const gapX = size * 0.12;
  const rowWidth = n * size + (n - 1) * gapX;
  const startX = frame.left + w / 2 - rowWidth / 2;
  const y = top - gap * 1.5 - size;

  return Array.from({ length: n }, (_, index) => {
    const cx = startX + size / 2 + index * (size + gapX);
    return { x: cx - size / 2, y, size, cx, cy: y + size / 2 };
  });
}

/**
 * Скорость действия рядом со значком слота. У одного слота — за спиной персонажа (слева, если он смотрит вправо,
 * и наоборот), у нескольких — над каждым. Спрайты по умолчанию смотрят влево, отражение разворачивает их вправо.
 */
function speedLabel(token, speed, size, count) {
  const label = new PIXI.Text(String(speed), {
    fontFamily: "Limbus Condensed, Oswald, sans-serif", fontWeight: "700", fontSize: Math.round(size * (count > 1 ? 0.75 : 0.9)),
    fill: 0xffd45a, stroke: 0x3a1c00, strokeThickness: Math.max(4, Math.round(size * 0.12)),
    dropShadow: true, dropShadowColor: 0xff9b1f, dropShadowBlur: 6, dropShadowDistance: 0, dropShadowAlpha: 0.8
  });
  label.resolution = 2;
  label.anchor.set(0.5);
  if (count > 1) label.position.set(0, -size * 0.82);
  else label.position.set((token.document.texture.scaleX < 0 ? -1 : 1) * size * 0.82, 0);
  return label;
}

/** Данные для отрисовки */
function collect(actor) {
  const system = actor.system;
  const isCharacter = actor.type === "character";
  const health = system.health;

  const strips = [];
  for (let i = 0; i < health.strips; i++) {
    const current = Math.max(0, Math.min(health.perStrip, health.value - i * health.perStrip));
    strips.push({ current, max: health.perStrip });
  }

  return {
    isCharacter,
    light: {
      value: clamp(Number(system.light?.value) || 0, 0, 10),
      max: clamp(Number(system.light?.max) || 0, 0, 10)
    },
    strips,
    trauma: Number(health.trauma) || 0,
    sanity: isCharacter
      ? {
        value: Number(system.sanity?.value) || 0,
        min: Number(system.sanity?.min) || 0,
        max: Number(system.sanity?.max) || 0
      }
      : null,
    exhaustion: isCharacter ? (Number(system.exhaustion?.value) || 0) : 0,
    statuses: actor.items
      .filter((item) => item.type === "status" && (Number(item.system.count) || 0) > 0)
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
      .map((item) => ({
        id: item.id,
        icon: item.img || DEFAULT_STATUS_ICON,
        count: Number(item.system.count) || 0
      }))
  };
}

/* -------------------------------------------- */
/*  Геометрия                                   */
/* -------------------------------------------- */

function hexPoints(cx, cy, r) {
  const points = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 90);
    points.push(cx + r * Math.cos(angle), cy + r * Math.sin(angle));
  }
  return points;
}

/** Сплюснутый восьмиугольник — платформа под ногами */
function octagonPoints(cx, cy, rx, ry) {
  return [
    cx - rx * 0.6, cy - ry, cx + rx * 0.6, cy - ry,
    cx + rx, cy - ry * 0.3, cx + rx, cy + ry * 0.3,
    cx + rx * 0.6, cy + ry, cx - rx * 0.6, cy + ry,
    cx - rx, cy + ry * 0.3, cx - rx, cy - ry * 0.3
  ];
}

/* -------------------------------------------- */
/*  Отрисовка                                   */
/* -------------------------------------------- */

/** Рамка токена: угловые скобки в духе прицела/рамки REC из игры */
function drawFrame(hud, frame, color) {
  const { left: l, top: t, right: r, bottom: b } = frame;
  const len = clamp(Math.min(frame.width, frame.height) * 0.24, 10, 40);

  const brackets = (g) => {
    g.moveTo(l, t + len).lineTo(l, t).lineTo(l + len, t);
    g.moveTo(r - len, t).lineTo(r, t).lineTo(r, t + len);
    g.moveTo(r, b - len).lineTo(r, b).lineTo(r - len, b);
    g.moveTo(l + len, b).lineTo(l, b).lineTo(l, b - len);
  };

  const g = new PIXI.Graphics();
  g.lineStyle(1, color, 0.3).drawRect(l, t, r - l, b - t);
  g.lineStyle(5, 0x000000, 0.9);
  brackets(g);
  g.lineStyle(7, color, 0.18);
  brackets(g);
  g.lineStyle(2.4, color, 1);
  brackets(g);
  g.lineStyle(0).beginFill(color, 1);
  for (const [x, y] of [[l, t], [r, t], [r, b], [l, b]]) g.drawRect(x - 2.5, y - 2.5, 5, 5);
  g.endFill();
  hud.addChild(g);
}

/** «Свет»: шестиугольники дугой над головой, у каждого своя тёмная подложка и свой контейнер (для анимации клика) */
function drawLight(hud, data, x0, w, bottomY, register) {
  const count = data.light.max;
  if (count <= 0) return;

  const r = Math.min(Math.max(w * 0.075, 7), (w * 1.0) / (count * 2.15));
  const step = r * 2.15;
  const cx = x0 + w / 2;
  const startX = cx - ((count - 1) * step) / 2;
  const halfSpan = Math.max(step, ((count - 1) * step) / 2);
  const sag = r * 1.5;
  const apexY = bottomY - r * 1.15 - sag;

  for (let i = 0; i < count; i++) {
    const hx = startX + i * step;
    const t = (hx - cx) / halfSpan;
    const hy = apexY + t * t * sag;
    const filled = i < data.light.value;

    // центр контейнера — середина шестиугольника, поэтому он сжимается и трясётся «на месте»
    const cell = new PIXI.Container();
    cell.position.set(hx, hy);
    const g = new PIXI.Graphics();

    // подложка
    g.lineStyle(2.5, 0x000000, 1).beginFill(COLOR_DARK, 0.9).drawPolygon(hexPoints(0, 0, r * 1.14)).endFill();
    g.lineStyle(1, COLOR_BRONZE, 0.95).drawPolygon(hexPoints(0, 0, r * 1.14));

    if (filled) {
      g.lineStyle(1.5, 0x000000, 1).beginFill(COLOR_LIGHT, 1).drawPolygon(hexPoints(0, 0, r * 0.86)).endFill();
      g.lineStyle(0).beginFill(COLOR_LIGHT_HI, 0.75).drawPolygon(hexPoints(0, -r * 0.08, r * 0.42)).endFill();
    } else {
      g.lineStyle(1.4, 0xb8b8b8, 0.85).beginFill(0x000000, 0.55).drawPolygon(hexPoints(0, 0, r * 0.8)).endFill();
    }

    cell.addChild(g);
    hud.addChild(cell);
    register("light", `light:${i}`, cell, { x: hx - step / 2, y: hy - r * 1.3, w: step, h: r * 2.6 }, { pts: hexPoints(0, 0, r * 1.14) });
  }
}

/** Платформа у ног: полупрозрачный восьмиугольник с красным ободком */
function drawPlatform(hud, cx, cy, rx, ry) {
  const pts = octagonPoints(cx, cy, rx, ry);
  const g = new PIXI.Graphics();
  g.lineStyle(5, 0x000000, 0.85).drawPolygon(pts);
  g.lineStyle(0).beginFill(0x1a0707, 0.6).drawPolygon(pts).endFill();
  g.lineStyle(3, COLOR_RIM, 1).drawPolygon(pts);
  hud.addChild(g);
}

/**
 * Полоса здоровья, как в игре: цельная линия вдоль нижнего края платформы.
 * Засечки и белые стрелки отделяют полоски здоровья. (cx, cy) — центр платформы.
 */
function drawHealth(hud, data, cx, cy, rx, ry, offset, thick, register = null) {
  const count = data.strips.length;
  const total = data.strips.reduce((sum, s) => sum + s.max, 0);
  if (!count || total <= 0) return;
  const pct = clamp(data.strips.reduce((sum, s) => sum + s.current, 0) / total, 0, 1);
  const half = thick / 2;

  // Ломаная от левого угла платформы через низ к правому, координаты от центра платформы
  const side = [[-rx - offset, -ry * 0.15], [-rx - offset, ry * 0.3 + offset * 0.4], [-rx * 0.6 - offset * 0.3, ry + offset]];
  const path = [...side, ...side.map(([x, y]) => [-x, y]).reverse()];

  const segs = [];
  let length = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, ay] = path[i];
    const [bx, by] = path[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    // нормаль наружу от платформы
    segs.push({ ax, ay, bx, by, len, from: length, nx: -(by - ay) / len, ny: (bx - ax) / len });
    length += len;
  }

  /** Точка на расстоянии d по линии и нормаль в ней (на изломах — «усовое» соединение) */
  const at = (d) => {
    const i = Math.max(0, segs.findIndex((s) => d <= s.from + s.len + 0.001));
    const s = segs[i];
    const t = clamp((d - s.from) / s.len, 0, 1);
    let { nx, ny } = s;
    const next = t > 0.999 ? segs[i + 1] : (t < 0.001 ? segs[i - 1] : null);
    if (next) {
      const k = 1 + s.nx * next.nx + s.ny * next.ny;
      nx = (s.nx + next.nx) / k;
      ny = (s.ny + next.ny) / k;
    }
    return { x: s.ax + (s.bx - s.ax) * t, y: s.ay + (s.by - s.ay) * t, nx, ny };
  };

  /** Многоугольник участка линии [d0, d1] толщиной 2h */
  const ribbon = (d0, d1, h) => {
    const stops = [d0, ...segs.map((s) => s.from).filter((d) => d > d0 && d < d1), d1].map(at);
    return [
      ...stops.flatMap((p) => [p.x + p.nx * h, p.y + p.ny * h]),
      ...stops.reverse().flatMap((p) => [p.x - p.nx * h, p.y - p.ny * h])
    ];
  };

  const box = new PIXI.Container();
  box.position.set(cx, cy);
  const g = new PIXI.Graphics();
  g.lineStyle(3, 0x000000, 1).beginFill(COLOR_HEALTH_BG, 0.95).drawPolygon(ribbon(0, length, half)).endFill();

  // Заполнение с переходом от красного к оранжевому
  g.lineStyle(0);
  const pieces = 32;
  const filled = length * pct;
  for (let i = 0; i < pieces; i++) {
    const d0 = (length * i) / pieces;
    if (d0 >= filled) break;
    const t = i / (pieces - 1);
    const color = (Math.round(0xd3 + (0xff - 0xd3) * t) << 16) | (Math.round(0x2a + (0x86 - 0x2a) * t) << 8) | 0x18;
    g.beginFill(color, 1).drawPolygon(ribbon(d0, Math.min(filled, (length * (i + 1)) / pieces + 0.6), half - 1)).endFill();
  }

  // Засечки между полосками и стрелки под ними
  const arrow = Math.max(4, thick * 0.8);
  for (let i = 1; i < count; i++) {
    const p = at((length * i) / count);
    const tx = p.ny;
    const ty = -p.nx;
    g.lineStyle(Math.max(2, thick * 0.35), 0x000000, 1)
      .moveTo(p.x + p.nx * (half + 1), p.y + p.ny * (half + 1))
      .lineTo(p.x - p.nx * (half + 1), p.y - p.ny * (half + 1));
    const tip = half + 1;
    const base = tip + arrow;
    g.lineStyle(1, 0x000000, 1).beginFill(0xffffff, 1).drawPolygon([
      p.x + p.nx * tip, p.y + p.ny * tip,
      p.x + p.nx * base + tx * arrow * 0.6, p.y + p.ny * base + ty * arrow * 0.6,
      p.x + p.nx * base - tx * arrow * 0.6, p.y + p.ny * base - ty * arrow * 0.6
    ]).endFill();
  }
  box.addChild(g);
  hud.addChild(box);

  // Кликается только низ линии, чтобы не перехватывать клики по ногам персонажа
  const top = ry * 0.3;
  register?.("health", "bar", box,
    { x: cx - rx - offset - half, y: cy + top, w: (rx + offset + half) * 2, h: ry + offset + half - top },
    { pts: ribbon(0, length, half + 2) }, ["hp"]);
}

/** Суммарное здоровье — крупное красное число с градиентом и толстой обводкой, как в бою */
function makeHealthTotal(data, size) {
  const total = data.strips.reduce((sum, s) => sum + s.current, 0);
  const label = makeText(Math.round(total), size, 0xff4a3a);
  label.style.fill = [0xff8a70, 0xe0261a];
  label.style.strokeThickness = Math.max(4, Math.round(size * 0.22));
  return label;
}

/** Разум — круглый значок, как в Limbus Company: синий в плюсе, красный в минусе. Возвращает контейнер значка. */
function drawSanityBadge(hud, sanity, cx, cy, r, fs) {
  const { value, min, max } = sanity;
  const [fill, ring, hi, text] = value > 0
    ? [0x1d4380, 0x4f8fe8, 0xbcdcff, 0xe6f2ff]
    : value < 0
      ? [0x5c1717, 0xc8362c, 0xff9a8c, 0xffe3df]
      : [0x33333b, 0x9a9aa2, 0xf0f0f4, 0xf0f0f4];
  const limit = Math.abs(value > 0 ? max : min);
  const pct = limit > 0 ? clamp(Math.abs(value) / limit, 0, 1) : 0;

  const box = new PIXI.Container();
  box.position.set(cx, cy);

  const g = new PIXI.Graphics();
  g.lineStyle(3, 0x000000, 1).beginFill(fill, 0.97).drawCircle(0, 0, r).endFill();
  g.lineStyle(Math.max(2, r * 0.18), ring, 1).drawCircle(0, 0, r * 0.84);
  // дуга — насколько разум близок к пределу; в минусе идёт против часовой стрелки
  if (pct > 0) {
    g.lineStyle(Math.max(2, r * 0.14), hi, 1);
    const start = -Math.PI / 2;
    if (pct >= 1) g.drawCircle(0, 0, r * 0.84);
    else {
      const end = start + Math.PI * 2 * pct * Math.sign(value);
      g.moveTo(Math.cos(start) * r * 0.84, Math.sin(start) * r * 0.84).arc(0, 0, r * 0.84, start, end, value < 0);
    }
  }
  g.lineStyle(1.2, COLOR_BRONZE, 0.95).drawCircle(0, 0, r + 1);
  box.addChild(g);

  const label = makeText(value, Math.min(fs * 1.3, r * 1.15), text);
  label.anchor.set(0.5);
  box.addChild(label);

  hud.addChild(box);
  return box;
}

/** Имя токена — наклонный тег сбоку от рамки (вместо штатной плашки Foundry) */
function drawNameTag(hud, name, x, y, th, maxW) {
  const label = makeText(String(name).toUpperCase(), th * 0.56, COLOR_CREAM);
  label.style.letterSpacing = 1;
  label.style.strokeThickness = Math.max(2, Math.round(th * 0.1));

  // длинные имена обрезаем с многоточием
  const slant = th * 0.35;
  const pad = 8;
  const textMax = maxW - slant * 2 - pad * 2;
  let text = String(name).toUpperCase();
  while (label.width > textMax && text.length > 1) {
    text = text.slice(0, -1);
    label.text = `${text.trimEnd()}…`;
  }

  const width = label.width + slant * 2 + pad * 2;
  const pts = [x + slant, y, x + width, y, x + width - slant, y + th, x, y + th];

  const g = new PIXI.Graphics();
  g.lineStyle(3, 0x000000, 1).beginFill(COLOR_DARK, 0.92).drawPolygon(pts).endFill();
  g.lineStyle(0).beginFill(0x4a0f0c, 0.55)
    .drawPolygon([x + slant * 0.5, y + th * 0.55, x + width - slant * 0.5, y + th * 0.55, x + width - slant, y + th, x, y + th])
    .endFill();
  g.lineStyle(1.2, COLOR_BRONZE, 1).drawPolygon(pts);
  // оранжевая полоска на левом косом краю
  g.lineStyle(Math.max(3, th * 0.14), COLOR_ORANGE, 1).moveTo(x + slant, y + 1).lineTo(x + 1, y + th - 1);
  hud.addChild(g);

  label.anchor.set(0, 0.5);
  label.position.set(x + slant + pad + 2, y + th / 2);
  hud.addChild(label);
}

/**
 * Область, под которую подстраивается HUD (координаты локальные для токена).
 * При Image Fit Mode = Cover изображение может выходить за клетку токена, поэтому берём реальные
 * границы изображения (объединённые с клеткой); в остальных режимах — сама клетка.
 */
export function getFrame(token) {
  const cellW = token.w ?? token.document.width * canvas.grid.sizeX;
  const cellH = token.h ?? token.document.height * canvas.grid.sizeY;
  let left = 0, top = 0, right = cellW, bottom = cellH;

  const mesh = token.mesh;
  if (token.document.texture?.fit === "cover" && mesh && mesh.width > 0 && mesh.height > 0) {
    const ax = mesh.anchor?.x ?? 0.5;
    const ay = mesh.anchor?.y ?? 0.5;
    const mw = Math.abs(mesh.width);
    const mh = Math.abs(mesh.height);

    // token.mesh живёт в мировых координатах сцены, поэтому переводим его позицию в локальные координаты токена
    const mx = mesh.x - token.document.x;
    const my = mesh.y - token.document.y;

    const mLeft = mx - mw * ax;
    const mTop = my - mh * ay;
    const mRight = mx + mw * (1 - ax);
    const mBottom = my + mh * (1 - ay);

    // Защита от аномальных значений (например, пока текстура не загрузилась): рамка не может быть
    // в разы больше клетки токена
    const limit = 4;
    const sane = [mLeft, mTop, mRight, mBottom].every(Number.isFinite)
      && (mRight - mLeft) <= cellW * limit && (mBottom - mTop) <= cellH * limit;

    if (sane) {
      left = Math.min(left, mLeft);
      top = Math.min(top, mTop);
      right = Math.max(right, mRight);
      bottom = Math.max(bottom, mBottom);
    }
  }

  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function isWanted(token) {
  return !!(token._flHudHover || token.controlled || token._flInfo || token._flHudSticky);
}

/** Идёт ли у токена действие (прицеливание или выбранное действие): значок должен оставаться видимым */
function actionIsActive(token) {
  if (!actionBridge || !canView(token.actor)) return false;
  // В бою слоты участников со Скоростью видны всем, не только владельцам
  return (canEdit(token.actor) && !!actionBridge.isActive?.(token)) || !!actionBridge.inCombat?.(token);
}

async function drawHud(token) {
  const actor = token.actor;
  if (!isWanted(token) && !actionIsActive(token)) return;

  if (!canView(actor)) {
    removeHud(token);
    return;
  }

  const seq = (token._flHudSeq = (token._flHudSeq ?? 0) + 1);
  const data = collect(actor);

  // Слоты действий: у выделенного токена или пока есть действие/разбитый слот, и только владельцу
  const actionState = (actionBridge && ((canEdit(actor) && (token.controlled || actionIsActive(token))) || actionBridge.inCombat?.(token)))
    ? (actionBridge.getState(token) ?? { slots: [{ overlay: null, broken: false, aiming: false, active: false }] })
    : null;

  const iconPaths = new Set([ICON_TRAUMA, ICON_EXHAUSTION, ...data.statuses.map((s) => s.icon)]);
  if (actionState) {
    iconPaths.add(ICON_EMPTY_ACTION);
    iconPaths.add(ICON_STAGGER_ACTION);
    for (const slot of actionState.slots) if (slot.overlay) iconPaths.add(slot.overlay);
  }
  await Promise.all([...iconPaths].map(getTexture));

  // За время загрузки токен мог перестать быть нужным или перерисоваться заново
  if ((!isWanted(token) && !actionIsActive(token)) || token._flHudSeq !== seq || token.destroyed) return;

  // Токен не выделен и не наведён, но действие идёт: рисуем только значок действия, без остального HUD
  const iconOnly = !isWanted(token);

  const frame = getFrame(token);
  const w = frame.width;
  const cx = frame.left + w / 2;
  const fs = clamp(w * 0.1, 10, 26);
  const gap = Math.max(3, Math.round(w * 0.025));

  const hud = new PIXI.Container();
  hud.eventMode = "none";
  hud.interactiveChildren = false;
  hud.zIndex = 1000;

  // Области правки кликом (локальные координаты токена): заполняются только для владельца.
  // Каждая область — отдельный элемент (ячейка света, полоска здоровья, иконка...): key — какой ресурс править,
  // cell — какой именно элемент анимировать. Объекты-цели записываются в targets, чтобы анимация
  // продолжалась, даже если HUD перерисуется в её разгаре.
  const editable = canEdit(actor);
  const regions = [];
  const targets = new Map();
  const register = (key, cell, obj, rect, shape = null, also = []) => {
    targets.set(cell, { obj, x: obj.x, y: obj.y, shape, rect });
    if (editable && rect && rect.w > 0 && rect.h > 0) regions.push({ key, cell, also, rect });
  };

  // Рамка: выделенный токен — оранжевая, наведённый — кремовая
  if (!iconOnly) {
    drawFrame(hud, frame, token.controlled ? COLOR_ORANGE : COLOR_CREAM);

    // Свет — дугой над головой
    drawLight(hud, data, frame.left, w, frame.top - gap, register);
  }

  // Слоты действий — ряд выше света. Поверх пустого слота рисуется иконка выбранного действия,
  // разбитый слот показывается картинкой StaggerAction и не реагирует на обычные клики
  if (actionState) {
    const layouts = actionSlotsLayout(token, actionState.slots.length);
    const empty = textureCache.get(ICON_EMPTY_ACTION);
    const stagger = textureCache.get(ICON_STAGGER_ACTION);

    actionState.slots.forEach((slot, index) => {
      const layout = layouts[index];
      const box = new PIXI.Container();
      box.position.set(layout.cx, layout.cy);

      const base = slot.broken ? (stagger ?? empty) : empty;
      if (base) {
        // мягкая оранжевая подсветка-контур, пока слот активен (прицеливание или выбранное действие)
        if (slot.active && !slot.broken) {
          const glow = makeSprite(base, layout.size * 1.16);
          glow.anchor.set(0.5);
          glow.tint = COLOR_ORANGE;
          glow.alpha = 0.6;
          box.addChild(glow);
        }
        const sprite = makeSprite(base, layout.size);
        sprite.anchor.set(0.5);
        box.addChild(sprite);
      }

      const overlayTexture = (!slot.broken && slot.overlay) ? textureCache.get(slot.overlay) : null;
      if (overlayTexture) {
        const overlay = makeSprite(overlayTexture, layout.size * 0.7);
        overlay.anchor.set(0.5);
        box.addChild(overlay);
      }

      if (slot.speed !== undefined) box.addChild(speedLabel(token, slot.speed, layout.size, layouts.length));

      hud.addChild(box);
      register("action", `action:${index}`, box,
        { x: layout.cx - layout.size * 0.6, y: layout.cy - layout.size * 0.6, w: layout.size * 1.2, h: layout.size * 1.2 },
        { radius: layout.size * 0.46 });
    });
  }

  // Только значок действия (токен не выделен и не наведён): без платформы, здоровья и прочего
  if (iconOnly) {
    removeHud(token);
    token._flHud = hud;
    token._flHudIconOnly = true;
    token._flHudRegions = regions;
    token._flHudTargets = targets;
    const first = regions[0]?.rect ?? { x: 0, y: 0, w: 0, h: 0 };
    token._flHudBounds = unionBounds(
      { left: first.x, top: first.y, right: first.x + first.w, bottom: first.y + first.h }, regions, gap * 2
    );
    token.addChild(hud);
    return;
  }

  // Платформа у ног
  const rx = w * 0.4;
  const ry = clamp(w * 0.1, 9, 26);
  const pcy = frame.bottom - ry * 0.8;
  drawPlatform(hud, cx, pcy, rx, ry);

  // Здоровье — число слева от платформы. Центр текста — его точка позиционирования, чтобы он сжимался из середины
  const hp = makeHealthTotal(data, clamp(w * 0.27, 20, 60));
  // Полоса здоровья идёт вокруг платформы, число и значок отодвинуты за неё
  const barThick = Math.round(clamp(w * 0.048, 7, 14));
  const barOffset = barThick / 2 + 6;
  const hpRight = cx - rx - barOffset - barThick / 2 - 4;
  const hpY = pcy - ry * 0.45;
  hp.anchor.set(0.5);
  hp.position.set(hpRight - hp.width / 2, hpY);
  hud.addChild(hp);
  register("health", "hp", hp, { x: hpRight - hp.width - 2, y: hpY - hp.height / 2, w: hp.width + 4, h: hp.height });

  // Разум — значок справа от платформы, зеркально числу здоровья (тот же отступ, та же высота)
  if (data.sanity) {
    const br = Math.round(clamp(hp.height * 0.44, 12, 32));
    const bx = cx + rx + barOffset + barThick / 2 + 4 + br;
    const badge = drawSanityBadge(hud, data.sanity, bx, hpY, br, fs);
    register("sanity", "sanity", badge, { x: bx - br, y: hpY - br, w: br * 2, h: br * 2 }, { radius: br });
  }

  // Под платформой
  drawHealth(hud, data, cx, pcy, rx, ry, barOffset, barThick, register);
  let y = pcy + ry + barOffset + barThick * 1.3 + gap;

  // Имя — тегом сбоку от рамки, на уровне верхней скобки
  const showName = token.document.displayName !== CONST.TOKEN_DISPLAY_MODES.NONE;
  if (showName && token.document.name) {
    const th = Math.round(clamp(w * 0.13, 18, 34));
    drawNameTag(hud, token.document.name, frame.right + gap * 1.5, frame.top + gap, th, w * 1.6);
  }

  // Ряд иконок: травмы, истощение, статус-эффекты (число слева от иконки).
  // Владельцу травмы и истощение показываются и при 0 (приглушёнными), чтобы было на чём править значение.
  const items = [];
  if (data.trauma > 0 || editable) {
    items.push({ key: "trauma", texture: textureCache.get(ICON_TRAUMA), count: data.trauma, color: 0xff7060, dim: data.trauma <= 0 });
  }
  if (data.exhaustion > 0 || (editable && data.isCharacter)) {
    items.push({ key: "exhaustion", texture: textureCache.get(ICON_EXHAUSTION), count: data.exhaustion, color: 0xd8d8d8, dim: data.exhaustion <= 0 });
  }
  for (const status of data.statuses) {
    items.push({ key: `status:${status.id}`, texture: textureCache.get(status.icon), count: status.count, color: 0xffffff });
  }

  if (items.length) {
    const size = Math.round(clamp(w * 0.17, 20, 42));
    const itemGap = size * 0.45;
    for (const item of items) {
      item.label = makeText(item.count, size * 0.62, item.color);
      item.label.style.strokeThickness = Math.max(3, Math.round(size * 0.16));
      item.width = item.label.width + 2 + size;
    }

    // раскладка по рядам, в каждом ряду — по центру
    const maxRow = w * 1.3;
    const rows = [[]];
    let rowW = 0;
    for (const item of items) {
      const add = item.width + (rows.at(-1).length ? itemGap : 0);
      if (rowW + add > maxRow && rows.at(-1).length) {
        rows.push([]);
        rowW = 0;
      }
      rows.at(-1).push(item);
      rowW += item.width + (rows.at(-1).length > 1 ? itemGap : 0);
    }

    for (const row of rows) {
      const total = row.reduce((s, it) => s + it.width, 0) + itemGap * (row.length - 1);
      let x = cx - total / 2;
      for (const item of row) {
        // иконка вместе с числом — один контейнер с центром в середине (для анимации клика)
        const box = new PIXI.Container();
        box.position.set(x + item.width / 2, y + size / 2);
        if (item.dim) box.alpha = 0.4;

        item.label.anchor.set(0, 0.5);
        item.label.position.set(-item.width / 2, 0);
        box.addChild(item.label);
        if (item.texture) {
          const icon = makeSprite(item.texture, size);
          icon.position.set(-item.width / 2 + item.label.width + 2, -size / 2);
          box.addChild(icon);
        }
        hud.addChild(box);
        register(item.key, item.key, box, { x: x - 2, y, w: item.width + 4, h: size });
        x += item.width + itemGap;
      }
      y += size + 2;
    }
  }

  removeHud(token);
  token._flHud = hud;
  token._flHudIconOnly = false;
  token._flHudRegions = regions;
  token._flHudTargets = targets;
  token._flHudBounds = unionBounds(frame, regions, gap * 2);
  // Штатную рамку и плашку имени Foundry скрываем: вместо них — угловые скобки и именной тег HUD
  if (token.border) token.border.alpha = 0;
  if (token.nameplate) token.nameplate.alpha = 0;
  token.addChild(hud);
}

function removeHud(token) {
  if (token._flHud) {
    token._flHud.destroy({ children: true });
    token._flHud = null;
  }
  token._flHudRegions = [];
  token._flHudIconOnly = false;
  token._flHudTargets = null;
  token._flHudBounds = null;
  if (token.border && !token.destroyed) token.border.alpha = 1;
  if (token.nameplate && !token.destroyed) token.nameplate.alpha = 1;
}

/** Показать HUD, если токен наведён или выделен, иначе убрать */
export function syncHud(token) {
  if (isWanted(token) || actionIsActive(token)) drawHud(token);
  else {
    token._flHudSeq = (token._flHudSeq ?? 0) + 1;
    removeHud(token);
  }
}

/* -------------------------------------------- */
/*  Правка значений на токене                   */
/* -------------------------------------------- */

const HINT = "ЛКМ +1 · ПКМ −1 · Alt ×5";
const COMMIT_DELAY = 300;
const MAX_COUNT = 99;

/** Зажатая кнопка мыши, нажатая на ресурсе: { token, button } (чтобы проглотить её отпускание) */
let drag = null;
/** Накопленные, ещё не применённые шаги: { token, key, steps, timer } */
let pending = null;
/** Очередь применения изменений: новые не начинаются, пока не завершились предыдущие */
let applyChain = Promise.resolve();
/** Токены, у которых HUD держится, пока курсор внутри границ HUD (даже за пределами клетки) */
const stickyTokens = new Set();
const lastPointer = { x: -1, y: -1, overCanvas: false };
let tipEl = null;
let hoverFrame = 0;

function unionBounds(frame, regions, pad) {
  let left = frame.left, top = frame.top, right = frame.right, bottom = frame.bottom;
  for (const { rect } of regions) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }
  return { x: left - pad, y: top - pad, w: right - left + pad * 2, h: bottom - top + pad * 2 };
}

export const getView = () => canvas?.app?.canvas ?? canvas?.app?.view ?? null;

/** Экранные координаты (окно браузера) → координаты сцены */
export function clientToWorld(clientX, clientY) {
  const view = getView();
  if (!view || !canvas?.stage || !canvas.app?.screen) return null;
  const rect = view.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const global = new PIXI.Point(
    (clientX - rect.left) * (canvas.app.screen.width / rect.width),
    (clientY - rect.top) * (canvas.app.screen.height / rect.height)
  );
  return canvas.stage.toLocal(global);
}

const inside = (rect, x, y) => !!rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;

/** Какая область правки HUD находится под курсором */
function hitTest(clientX, clientY) {
  if (!canvas?.ready || !canvas.tokens) return null;
  const point = clientToWorld(clientX, clientY);
  if (!point) return null;

  for (const token of canvas.tokens.placeables) {
    if (!token._flHud || !token._flHudRegions?.length) continue;
    const lx = point.x - token.x;
    const ly = point.y - token.y;
    for (const region of token._flHudRegions) {
      if (inside(region.rect, lx, ly)) return { token, region };
    }
  }
  return null;
}

function pointerInBounds(token) {
  if (!token._flHudBounds) return false;
  const point = clientToWorld(lastPointer.x, lastPointer.y);
  return !!point && inside(token._flHudBounds, point.x - token.x, point.y - token.y);
}

function releaseSticky(token) {
  stickyTokens.delete(token);
  if (!token._flHudSticky) return;
  token._flHudSticky = false;
  if (!token.destroyed) syncHud(token);
}

/** Текущее значение, границы и подпись ресурса по ключу области */
function describe(token, key) {
  const actor = token?.actor;
  if (!actor) return null;
  const system = actor.system;
  const number = (value) => Number(value) || 0;

  switch (key) {
    case "health":
      return { label: "Здоровье", value: number(system.health?.value), min: 0, max: number(system.health?.max) };
    case "light":
      return { label: "Свет", value: number(system.light?.value), min: 0, max: clamp(number(system.light?.max), 0, 10) };
    case "sanity":
      return actor.type === "character"
        ? { label: "Разум", value: number(system.sanity?.value), min: number(system.sanity?.min), max: number(system.sanity?.max) }
        : null;
    case "trauma":
      return { label: "Травмы", value: number(system.health?.trauma), min: 0, max: TRAUMA_SLOTS };
    case "exhaustion":
      return actor.type === "character"
        ? { label: "Истощение", value: number(system.exhaustion?.value), min: 0, max: EXHAUSTION_SLOTS }
        : null;
  }

  if (key.startsWith("status:")) {
    const item = actor.items.get(key.slice(7));
    if (!item || item.type !== "status") return null;
    return { label: item.name, value: number(item.system.count), min: 0, max: MAX_COUNT, item };
  }
  return null;
}

/* ---- Подсказка рядом с курсором ---- */

function showTip(html) {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "fl-hud-tip";
    document.body.appendChild(tipEl);
  }
  tipEl.innerHTML = html;
  tipEl.style.left = `${Math.round(lastPointer.x + 18)}px`;
  tipEl.style.top = `${Math.round(lastPointer.y - 38)}px`;
  tipEl.style.display = "block";
}

function hideTip() {
  if (tipEl) tipEl.style.display = "none";
}

const escHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[c]));

function showHoverTip(hit) {
  if (hit.region.key === "action") {
    const slotIndex = Number(String(hit.region.cell).split(":")[1]) || 0;
    const hint = typeof actionBridge?.hint === "function" ? actionBridge.hint(hit.token, slotIndex) : actionBridge?.hint;
    showTip(`<b>${escHtml(actionBridge?.label ?? "Действие")}</b><span class="fl-hud-tip-hint">${escHtml(hint ?? "")}</span>`);
    return;
  }
  const info = describe(hit.token, hit.region.key);
  if (!info) return hideTip();
  showTip(`<b>${escHtml(info.label)}</b> ${info.value}<span class="fl-hud-tip-hint">${HINT}</span>`);
}

function showPendingTip() {
  if (!pending) return;
  const info = describe(pending.token, pending.key);
  if (!info) return hideTip();
  const target = clamp(info.value + pending.steps, info.min, info.max);
  const cls = target > info.value ? "up" : (target < info.value ? "down" : "");
  showTip(`<b>${escHtml(info.label)}</b> ${info.value} → <span class="fl-hud-tip-val ${cls}">${target}</span>`);
}

/* ---- Накопление и применение изменений ---- */

async function applyChange(token, key, steps) {
  const actor = token.actor;
  if (!actor || !canEdit(actor) || !steps) return;

  const info = describe(token, key);
  if (!info) return;

  const target = clamp(info.value + steps, info.min, info.max);
  const delta = target - info.value;
  if (!delta) return;

  switch (key) {
    case "health":
      if (delta > 0) await actor.healDamage(delta);
      else await actor.takeDamage(-delta, "Ручная правка здоровья", { ignoreBurnout: true });
      break;
    case "light":
      await actor.update({ "system.light.value": target });
      break;
    case "sanity":
      await actor.changeSanity(delta);
      break;
    case "trauma":
      await actor.update({ "system.health.trauma": target });
      break;
    case "exhaustion":
      await actor.update({ "system.exhaustion.value": target });
      break;
    default:
      if (info.item) await info.item.update({ "system.count": target });
  }
}

function commit() {
  if (!pending) return;
  const { token, key, steps, timer } = pending;
  clearTimeout(timer);
  pending = null;
  hideTip();
  if (!steps) return;

  applyChain = applyChain
    .then(() => applyChange(token, key, steps))
    .catch((error) => console.error("Fixers-Losers | Не удалось изменить значение через HUD", error));
}

function addSteps(token, key, delta) {
  if (pending && (pending.token !== token || pending.key !== key)) commit();

  const info = describe(token, key);
  if (!info) return;

  pending ??= { token, key, steps: 0, timer: null };
  // шаги не уходят за пределы, чтобы разворот колесика срабатывал сразу
  pending.steps = clamp(pending.steps + delta, info.min - info.value, info.max - info.value);

  clearTimeout(pending.timer);
  pending.timer = setTimeout(commit, COMMIT_DELAY);
  showPendingTip();
}

/* ---- События мыши (на window, в фазе перехвата: раньше обработчиков Foundry) ---- */

const stop = (event) => {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
};

/* ---- Эффект клика ---- */

/**
 * Нажатие на элемент ощущается как нажатие клавиши: элемент (ячейка света, полоска здоровья, иконка...) быстро
 * «проваливается», потом пружинит обратно с перелётом и лёгкой тряской, поверх него — цветная вспышка и искры.
 * Анимируется именно нажатый элемент, а не все ячейки ресурса. Цель ищется по id на каждом кадре,
 * поэтому перерисовка HUD после применения значения анимацию не обрывает.
 *
 * Если значение упёрлось в предел (ноль/максимум), элемент не «нажимается», а коротко дёргается в стороны.
 */
const clickAnims = [];

function resetTarget(target) {
  if (!target?.obj || target.obj.destroyed) return;
  target.obj.scale.set(1);
  target.obj.rotation = 0;
  target.obj.position.set(target.x, target.y);
}

function cleanupAnim(anim) {
  if (anim.flash && !anim.flash.destroyed) anim.flash.destroy();
  if (anim.fx && !anim.fx.destroyed) anim.fx.destroy({ children: true });
  resetTarget(anim.token._flHudTargets?.get(anim.id));
}

/** Пучок искр от элемента: вверх при прибавлении, вниз при убавлении */
function spawnSparks(anim, target) {
  const fx = new PIXI.Container();
  fx.position.set(target.x, target.y);
  fx.zIndex = 1001;
  fx.eventMode = "none";

  const dir = anim.positive ? -1 : 1;
  const color = anim.positive ? 0x8dff9a : 0xff5a45;
  const spread = Math.max(6, (target.rect?.w ?? 20) * 0.35);
  const count = anim.big ? 8 : 4;
  anim.sparks = [];
  for (let i = 0; i < count; i++) {
    const size = 1.8 + Math.random() * 2.2;
    const node = new PIXI.Graphics();
    node.beginFill(color, 1).drawPolygon([0, -size * 1.4, size, 0, 0, size * 1.4, -size, 0]).endFill();
    node.position.set((Math.random() - 0.5) * spread * 2, (Math.random() - 0.5) * 6);
    fx.addChild(node);
    anim.sparks.push({ node, vx: (Math.random() - 0.5) * 50, vy: dir * (45 + Math.random() * 60) });
  }
  anim.token.addChild(fx);
  anim.fx = fx;
}

function applyAnim(anim, target, p) {
  const obj = target.obj;
  if (!obj || obj.destroyed) return;

  const { positive, big, moved, secondary, neutral } = anim;
  const color = !moved ? 0x9a9a9a : (neutral ? 0xffc873 : (positive ? 0x8dff9a : 0xff5a45));
  let scale = 1, rotation = 0, dx = 0, dy = 0;

  if (moved) {
    // «Кнопка»: быстрое сжатие, затем затухающая пружина с перелётом за 1
    const depth = (big ? 0.34 : 0.24) * (secondary ? 0.5 : 1);
    const press = 0.22;
    if (p < press) {
      const k = p / press;
      scale = 1 - depth * (1 - (1 - k) * (1 - k));
    } else {
      const q = (p - press) / (1 - press);
      scale = 1 - depth * Math.exp(-3.6 * q) * Math.cos(q * Math.PI * 1.7);
    }

    // Лёгкая тряска (поворот) и небольшой толчок в сторону изменения
    const fade = 1 - p;
    rotation = Math.sin(p * Math.PI * 4) * fade * (big ? 0.2 : 0.12) * (secondary ? 0.4 : 1) * (positive ? 1 : -1);
    dy = (positive ? -1 : 1) * Math.sin(Math.min(1, p * 2.2) * Math.PI) * fade * (big ? 4 : 2.5) * (secondary ? 0.5 : 1);
  } else {
    // Упёрлись в предел: горизонтальный «отказ»
    dx = Math.sin(p * Math.PI * 6) * (1 - p) * (big ? 5 : 3.5);
  }

  obj.scale.set(scale);
  obj.rotation = rotation;
  obj.position.set(target.x + dx, target.y + dy);

  // Цветная вспышка внутри самого элемента (движется вместе с ним); у вторичных элементов без вспышки
  if (!secondary && obj.addChild) {
    if (!anim.flash || anim.flash.destroyed || anim.flash.parent !== obj) {
      const rect = target.rect;
      const flash = new PIXI.Graphics();
      flash.beginFill(color, 1);
      if (target.shape?.pts) flash.drawPolygon(target.shape.pts);
      else if (target.shape?.radius) flash.drawCircle(0, 0, target.shape.radius);
      else if (rect) flash.drawRoundedRect(rect.x - target.x, rect.y - target.y, rect.w, rect.h, 4);
      flash.endFill();
      obj.addChild(flash);
      anim.flash = flash;
    }
    anim.flash.alpha = (1 - p) * (1 - p) * (moved ? 0.6 : 0.25);
  }
}

function tickClickAnims() {
  const ticker = canvas?.app?.ticker;
  const now = performance.now();

  for (let i = clickAnims.length - 1; i >= 0; i--) {
    const anim = clickAnims[i];
    const p = (now - anim.start) / anim.duration;

    if (anim.token.destroyed || p >= 1) {
      if (!anim.token.destroyed) cleanupAnim(anim);
      clickAnims.splice(i, 1);
      continue;
    }

    // цель берём заново: если HUD перерисовался, это уже новый объект
    const target = anim.token._flHudTargets?.get(anim.id);
    if (target) applyAnim(anim, target, p);

    if (anim.sparks && anim.fx && !anim.fx.destroyed) {
      const dt = (ticker?.deltaMS ?? 16) / 1000;
      for (const spark of anim.sparks) {
        spark.node.x += spark.vx * dt;
        spark.node.y += spark.vy * dt;
        spark.node.alpha = 1 - p;
      }
    }
  }

  if (!clickAnims.length) ticker?.remove(tickClickAnims);
}

/**
 * @param {Token} token
 * @param {object} region  Область HUD, по которой кликнули ({ cell, also })
 * @param {boolean} positive  true — увеличение
 * @param {boolean} big       Alt (шаг 5): эффект сильнее
 * @param {boolean} moved     false — значение упёрлось в предел
 */
function playClickEffect(token, region, positive, big, moved = true, neutral = false) {
  const ticker = canvas?.app?.ticker;
  if (!token || token.destroyed || !ticker || !token._flHudTargets) return;

  // нажатый элемент + связанные (полоска здоровья → суммарное число)
  [region.cell, ...(region.also ?? [])].forEach((id, index) => {
    const target = token._flHudTargets.get(id);
    if (!target) return;

    // повторный клик по тому же элементу перезапускает анимацию («долбим» кнопку)
    for (let i = clickAnims.length - 1; i >= 0; i--) {
      if (clickAnims[i].token === token && clickAnims[i].id === id) {
        cleanupAnim(clickAnims[i]);
        clickAnims.splice(i, 1);
      }
    }

    const anim = {
      token, id, positive, big, moved, neutral,
      secondary: index > 0,
      start: performance.now(),
      duration: (big ? 480 : 380) * (moved ? 1 : 0.75),
      flash: null, fx: null, sparks: null
    };
    if (moved && !neutral && !anim.secondary) spawnSparks(anim, target);
    clickAnims.push(anim);
  });

  if (clickAnims.length && !ticker.started) ticker.start();
  ticker.remove(tickClickAnims);
  ticker.add(tickClickAnims);
}

function onPointerDown(event) {
  lastPointer.x = event.clientX;
  lastPointer.y = event.clientY;
  const view = getView();
  if (![0, 1, 2].includes(event.button) || !view || event.target !== view) return;

  // Идёт прицеливание действия: клики по канве обрабатывает token-actions.js
  if (actionBridge?.isBusy?.()) return;

  const hit = hitTest(event.clientX, event.clientY);
  if (!hit) return;

  // Скролл-клик (СКМ) работает только по слотам действий
  const isAction = hit.region.key === "action";
  if (event.button === 1 && !isAction) return;

  // Клик по ресурсу не должен тащить токен, рисовать рамку выделения или двигать сцену (ПКМ)
  stop(event);
  drag = { token: hit.token, button: event.button };

  // Слот действия: ЛКМ — выбрать/снять действие, Alt+ЛКМ — разбить/восстановить,
  // СКМ — добавить слот, Alt+СКМ — убрать слот. ПКМ ничего не делает
  if (isAction) {
    if ([0, 1, 2].includes(event.button)) {
      const slotIndex = Number(String(hit.region.cell).split(":")[1]) || 0;
      playClickEffect(hit.token, hit.region, true, false, true, true);
      actionBridge?.onIconClick?.(hit.token, slotIndex, event);
    }
    return;
  }

  // ЛКМ — увеличить, ПКМ — уменьшить; Alt — сразу на 5
  const amount = event.altKey ? 5 : 1;
  const same = pending && pending.token === hit.token && pending.key === hit.region.key;
  const before = same ? pending.steps : 0;
  addSteps(hit.token, hit.region.key, event.button === 0 ? amount : -amount);
  const after = pending?.steps ?? 0;

  // Если значение упёрлось в предел (ноль или максимум), элемент не «нажимается», а дёргается
  playClickEffect(hit.token, hit.region, event.button === 0, event.altKey, after !== before);
}

/** Отпускание кнопки, нажатой на ресурсе, не должно доходить до обработчиков Foundry */
function onPointerUp(event) {
  if (!drag || event.button !== drag.button) return;
  const { token } = drag;
  drag = null;
  stop(event);
  if (!token.destroyed) syncHud(token);
}

/** Контекстное меню от ПКМ по ресурсу не нужно */
function onContextMenu(event) {
  const view = getView();
  if (!view || event.target !== view) return;
  if (hitTest(event.clientX, event.clientY)) stop(event);
}

function onPointerMove(event) {
  lastPointer.x = event.clientX;
  lastPointer.y = event.clientY;
  const view = getView();
  lastPointer.overCanvas = !!view && event.target === view;

  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    updateHover();
  });
}

/** Отпустить HUD, когда курсор вышел за его границы; показать подсказку над ресурсом */
function updateHover() {
  for (const token of [...stickyTokens]) {
    if (token.destroyed || !pointerInBounds(token)) releaseSticky(token);
  }

  if (pending) return;
  const hit = lastPointer.overCanvas ? hitTest(lastPointer.x, lastPointer.y) : null;
  if (hit) showHoverTip(hit);
  else hideTip();
}

function cancelEditing() {
  drag = null;
  commit();
  hideTip();
  for (const token of [...stickyTokens]) releaseSticky(token);
}

/* -------------------------------------------- */
/*  Хуки                                        */
/* -------------------------------------------- */

export function registerTokenHudHooks() {
  // Шрифт HUD (объявлен в limbus-ui.css) — подгружаем заранее, чтобы PIXI-текст не мигал запасным
  document.fonts?.load?.('700 20px "Limbus Condensed"').catch(() => {});

  // Правка значений: ЛКМ по ресурсу HUD — +1, ПКМ — −1 (Alt — по 5)
  window.addEventListener("pointerdown", onPointerDown, { capture: true });
  window.addEventListener("pointerup", onPointerUp, { capture: true });
  window.addEventListener("contextmenu", onContextMenu, { capture: true });
  window.addEventListener("pointercancel", () => cancelEditing(), { capture: true });
  window.addEventListener("pointermove", onPointerMove, { capture: true, passive: true });
  window.addEventListener("blur", () => cancelEditing());

  // Наведение мыши. Если курсор ушёл с клетки токена, но остался внутри HUD (свет над головой,
  // иконки под платформой), HUD остаётся, чтобы можно было дотянуться до нужного ресурса
  Hooks.on("hoverToken", (token, hovered) => {
    token._flHudHover = hovered;

    if (hovered) {
      token._flHudSticky = false;
      stickyTokens.delete(token);
    } else if (token._flHud && !token._flHudIconOnly && token._flHudRegions?.length && pointerInBounds(token)) {
      token._flHudSticky = true;
      stickyTokens.add(token);
    }

    syncHud(token);
  });

  // Выделение ЛКМ: пока токен выделен, HUD остаётся и после ухода курсора
  Hooks.on("controlToken", (token) => syncHud(token));

  Hooks.on("destroyToken", (token) => {
    token._flHudHover = false;
    token._flHudSticky = false;
    stickyTokens.delete(token);
    if (drag?.token === token) drag = null;
    if (pending?.token === token) commit();
    removeHud(token);
  });

  Hooks.on("canvasTearDown", () => {
    cancelEditing();
    stickyTokens.clear();
  });

  // Размер, изображение или плашка имени изменились — перерисовываем
  Hooks.on("refreshToken", (token, flags) => {
    if (!isWanted(token) && !token._flHudIconOnly) return;
    if (flags?.refreshSize || flags?.refreshMesh || flags?.refreshNameplate) drawHud(token);
    else if (token._flHud && !token._flHudIconOnly) {
      if (token.border) token.border.alpha = 0;
      if (token.nameplate) token.nameplate.alpha = 0;
    }
  });

  // Любое изменение листа обновляет HUD, пока он показан (или пока виден значок действия)
  Hooks.on("updateActor", (actor) => {
    for (const token of actor.getActiveTokens()) syncHud(token);
  });

  // Действие токена хранится во флаге токена, поэтому его изменение тоже перерисовывает HUD
  Hooks.on("updateToken", (document) => {
    const token = document.object;
    if (token) syncHud(token);
  });

  // Статус-эффекты — предметы актёра: перерисовываем HUD при их добавлении, изменении и удалении
  const refreshForItem = (item) => {
    if (item.type !== "status" || !item.parent?.getActiveTokens) return;
    for (const token of item.parent.getActiveTokens()) {
      if (isWanted(token)) drawHud(token);
    }
  };
  Hooks.on("createItem", refreshForItem);
  Hooks.on("updateItem", refreshForItem);
  Hooks.on("deleteItem", refreshForItem);
}
