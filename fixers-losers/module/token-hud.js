/**
 * Подсказка-HUD над токеном при наведении мыши.
 *
 * Показывает «базовую» информацию по концепту:
 *   - Свет — ряд шестиугольников сверху (заполненные = текущий свет);
 *   - Здоровье — только полоски, в каждой текущее значение;
 *   - Травмы — иконка и число справа от здоровья (только если травмы есть);
 *   - Выгорание — серая полоска «текущее/лимит» (только у персонажей);
 *   - Истощение — иконка и число справа от выгорания (только у персонажей и только если есть);
 *   - Статус-эффекты — иконка и число (только если количество больше 0).
 *
 * HUD перерисовывается при любом изменении актёра, пока курсор на токене.
 */

const ASSET_PATH = "systems/fixers-losers/assets";
const DEFAULT_STATUS_ICON = `${ASSET_PATH}/ui_icons/CoinNegativeIcon.png`;
const ICON_TRAUMA = `${ASSET_PATH}/effects/Crippling_Injury.png`;
const ICON_EXHAUSTION = `${ASSET_PATH}/effects/Stressed.png`;

const COLOR_LIGHT = 0xffc90e;
const COLOR_HEALTH = 0xd32f2f;
const COLOR_HEALTH_BG = 0x2a0f0f;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/* -------------------------------------------- */
/*  Вспомогательные функции                     */
/* -------------------------------------------- */

const textureCache = new Map();

async function getTexture(path) {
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
  style.fontSize = size;
  style.fill = fill;
  style.stroke = 0x000000;
  style.strokeThickness = Math.max(2, Math.round(size / 5));
  style.fontWeight = "bold";
  style.dropShadow = false;
  style.wordWrap = false;
  return new TextClass(String(content), style);
}

function makeSprite(texture, size) {
  const sprite = new PIXI.Sprite(texture);
  sprite.width = size;
  sprite.height = size;
  return sprite;
}

/** Нужно ли показывать HUD этому пользователю */
function canView(actor) {
  if (!actor || !["character", "npc"].includes(actor.type)) return false;
  if (game.user.isGM) return true;
  return actor.testUserPermission(game.user, "OBSERVER");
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
    burnout: isCharacter
      ? { value: Number(system.burnout?.value) || 0, max: Number(system.burnout?.max) || 0 }
      : null,
    exhaustion: isCharacter ? (Number(system.exhaustion?.value) || 0) : 0,
    statuses: actor.items
      .filter((item) => item.type === "status" && (Number(item.system.count) || 0) > 0)
      .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
      .map((item) => ({
        icon: item.img || DEFAULT_STATUS_ICON,
        count: Number(item.system.count) || 0
      }))
  };
}

/* -------------------------------------------- */
/*  Отрисовка                                   */
/* -------------------------------------------- */

function hexPoints(cx, cy, r) {
  const points = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 90);
    points.push(cx + r * Math.cos(angle), cy + r * Math.sin(angle));
  }
  return points;
}

function stripPoints(x, y, width, height) {
  const bevel = Math.min(height * 0.5, width * 0.2);
  return [
    x + bevel, y,
    x + width - bevel, y,
    x + width, y + height / 2,
    x + width - bevel, y + height,
    x + bevel, y + height,
    x, y + height / 2
  ];
}

function drawLight(hud, data, x0, w, bottomY) {
  const count = data.light.max;
  if (count <= 0) return;

  const r = Math.min(Math.max(w * 0.07, 5), w / (count * 2));
  const step = r * 2;
  const startX = x0 + (w - count * step) / 2 + step / 2;
  const cy = bottomY - r - 1;
  const line = Math.max(1.5, r * 0.2);

  const g = new PIXI.Graphics();
  for (let i = 0; i < count; i++) {
    const filled = i < data.light.value;
    if (filled) g.lineStyle(line, 0x000000, 1).beginFill(COLOR_LIGHT, 1);
    else g.lineStyle(line, 0xe8e8e8, 1).beginFill(0x000000, 0.55);
    g.drawPolygon(hexPoints(startX + i * step, cy, r * 0.92));
    g.endFill();
  }
  hud.addChild(g);
}

function drawHealth(hud, data, x, y, width, bh, fs) {
  const count = data.strips.length;
  if (!count) return;

  const gap = 3;
  const sw = (width - gap * (count - 1)) / count;

  for (let i = 0; i < count; i++) {
    const strip = data.strips[i];
    const sx = x + i * (sw + gap);
    const pct = strip.max > 0 ? clamp(strip.current / strip.max, 0, 1) : 0;
    const points = stripPoints(sx, y, sw, bh);

    const bg = new PIXI.Graphics();
    bg.lineStyle(1.5, 0x000000, 1).beginFill(COLOR_HEALTH_BG, 0.95).drawPolygon(points).endFill();
    hud.addChild(bg);

    if (pct > 0) {
      const fill = new PIXI.Graphics();
      fill.beginFill(COLOR_HEALTH, 1).drawPolygon(points).endFill();
      // светлая полоса сверху для объёма
      fill.beginFill(0xff6f60, 0.45).drawRect(sx, y, sw, bh * 0.35).endFill();
      hud.addChild(fill);

      if (pct < 1) {
        const mask = new PIXI.Graphics();
        mask.beginFill(0xffffff).drawRect(sx, y - 1, sw * pct, bh + 2).endFill();
        hud.addChild(mask);
        fill.mask = mask;
      }
    }

    const outline = new PIXI.Graphics();
    outline.lineStyle(1.5, 0x000000, 1).drawPolygon(points);
    hud.addChild(outline);

    if (sw >= fs * 1.5) {
      const label = makeText(Math.round(strip.current), Math.min(fs, bh * 0.95));
      label.anchor.set(0.5);
      label.position.set(sx + sw / 2, y + bh / 2);
      hud.addChild(label);
    }
  }
}

function drawBurnout(hud, burnout, x, y, width, bh, fs) {
  const pct = burnout.max > 0 ? clamp(burnout.value / burnout.max, 0, 1) : 0;

  const g = new PIXI.Graphics();
  g.lineStyle(1.5, 0x000000, 1).beginFill(0x262626, 0.95).drawRect(x, y, width, bh).endFill();

  // Серый градиент: тёмный у начала, светлый у конца заполненной части
  const fillW = width * pct;
  if (fillW > 0) {
    const slices = 14;
    for (let i = 0; i < slices; i++) {
      const t = i / (slices - 1);
      const shade = Math.round(0x55 + (0xe6 - 0x55) * t);
      const color = (shade << 16) | (shade << 8) | shade;
      g.beginFill(color, 1).drawRect(x + (fillW / slices) * i, y, fillW / slices + 0.5, bh).endFill();
    }
  }
  g.lineStyle(1.5, 0x000000, 1).drawRect(x, y, width, bh);
  hud.addChild(g);

  const label = makeText(`${burnout.value}/${burnout.max}`, Math.min(fs * 0.9, bh));
  label.anchor.set(0.5);
  label.position.set(x + width / 2, y + bh / 2);
  hud.addChild(label);
}

/** Иконка + число справа от строки (травмы / истощение) */
function drawCounter(hud, texture, count, right, cy, size, fs) {
  if (!texture || count <= 0) return;

  const icon = makeSprite(texture, size);
  icon.position.set(right - size, cy - size / 2);
  hud.addChild(icon);

  const label = makeText(count, fs);
  label.anchor.set(1, 0.5);
  label.position.set(right - size - 2, cy);
  hud.addChild(label);
}

/**
 * Область, под которую подстраивается HUD (координаты локальные для токена).
 * При Image Fit Mode = Cover изображение может выходить за клетку токена, поэтому берём реальные
 * границы изображения (объединённые с клеткой); в остальных режимах — сама клетка.
 */
function getFrame(token) {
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
  return !!(token._flHudHover || token.controlled);
}

async function drawHud(token) {
  const actor = token.actor;
  if (!isWanted(token)) return;

  if (!canView(actor)) {
    removeHud(token);
    return;
  }

  const seq = (token._flHudSeq = (token._flHudSeq ?? 0) + 1);
  const data = collect(actor);

  const iconPaths = new Set([ICON_TRAUMA, ICON_EXHAUSTION, ...data.statuses.map((s) => s.icon)]);
  await Promise.all([...iconPaths].map(getTexture));

  // За время загрузки токен мог перестать быть нужным или перерисоваться заново
  if (!isWanted(token) || token._flHudSeq !== seq || token.destroyed) return;

  const frame = getFrame(token);
  const w = frame.width;
  const fs = clamp(w * 0.11, 10, 28);
  const bh = Math.round(clamp(w * 0.09, 10, 24));
  const isz = Math.round(bh * 1.3);
  const gap = Math.max(2, Math.round(bh * 0.2));

  const hud = new PIXI.Container();
  hud.eventMode = "none";
  hud.interactiveChildren = false;
  hud.zIndex = 1000;

  // Статусы: раскладка по строкам (сначала измеряем)
  const maxRowWidth = w;
  const statusRows = [[]];
  let rowWidth = 0;
  for (const status of data.statuses) {
    const texture = textureCache.get(status.icon);
    const label = makeText(Number(status.count) || 0, fs);
    const itemWidth = (texture ? isz + 2 : 0) + label.width + 8;

    if (rowWidth + itemWidth > maxRowWidth && statusRows.at(-1).length) {
      statusRows.push([]);
      rowWidth = 0;
    }
    statusRows.at(-1).push({ texture, label, itemWidth });
    rowWidth += itemWidth;
  }
  const statusRowCount = data.statuses.length ? statusRows.length : 0;

  // Свет — над изображением
  drawLight(hud, data, frame.left, w, frame.top - gap);

  // Нижний блок — под изображением (и под плашкой имени, если она показана)
  let y = frame.bottom + gap;
  const plate = token.nameplate;
  if (plate?.visible && plate.text) y = Math.max(y, plate.y + plate.height + gap);

  // Горизонтальные границы полосок (справа — место под иконки травм/истощения)
  const hasRight = data.trauma > 0 || data.exhaustion > 0;
  const reserve = hasRight ? isz + fs * 0.9 + 6 : 0;
  const left = frame.left;
  const rightEdge = frame.right;
  const barWidth = Math.max(10, rightEdge - reserve - left);

  // Здоровье + травмы
  drawHealth(hud, data, left, y, barWidth, bh, fs);
  drawCounter(hud, textureCache.get(ICON_TRAUMA), data.trauma, rightEdge, y + bh / 2, isz, fs);
  y += bh;

  // Выгорание + истощение
  if (data.burnout) {
    y += gap;
    const burnoutH = Math.round(bh * 0.9);
    const burnoutW = barWidth * 0.6;
    drawBurnout(hud, data.burnout, left + (barWidth - burnoutW) / 2, y, burnoutW, burnoutH, fs);
    drawCounter(hud, textureCache.get(ICON_EXHAUSTION), data.exhaustion, rightEdge, y + burnoutH / 2, isz, fs);
    y += burnoutH;
  }

  // Статус-эффекты
  if (statusRowCount) {
    y += gap;
    for (const row of statusRows) {
      let x = left;
      for (const item of row) {
        if (item.texture) {
          const icon = makeSprite(item.texture, isz);
          icon.position.set(x, y);
          hud.addChild(icon);
          x += isz + 2;
        }
        item.label.anchor.set(0, 0.5);
        item.label.position.set(x, y + isz / 2);
        hud.addChild(item.label);
        x += item.label.width + 8;
      }
      y += isz + 2;
    }
  }

  removeHud(token, false);
  token._flHud = hud;
  token.addChild(hud);
}

function removeHud(token) {
  if (token._flHud) {
    token._flHud.destroy({ children: true });
    token._flHud = null;
  }
}

/** Показать HUD, если токен наведён или выделен, иначе убрать */
function syncHud(token) {
  if (isWanted(token)) drawHud(token);
  else {
    token._flHudSeq = (token._flHudSeq ?? 0) + 1;
    removeHud(token);
  }
}

/* -------------------------------------------- */
/*  Хуки                                        */
/* -------------------------------------------- */

export function registerTokenHudHooks() {
  // Наведение мыши
  Hooks.on("hoverToken", (token, hovered) => {
    token._flHudHover = hovered;
    syncHud(token);
  });

  // Выделение ЛКМ: пока токен выделен, HUD остаётся и после ухода курсора
  Hooks.on("controlToken", (token) => syncHud(token));

  Hooks.on("destroyToken", (token) => {
    token._flHudHover = false;
    removeHud(token);
  });

  // Размер, изображение или плашка имени изменились — перерисовываем
  Hooks.on("refreshToken", (token, flags) => {
    if (!isWanted(token)) return;
    if (flags?.refreshSize || flags?.refreshMesh || flags?.refreshNameplate) drawHud(token);
  });

  // Любое изменение листа обновляет HUD, пока он показан
  Hooks.on("updateActor", (actor) => {
    for (const token of actor.getActiveTokens()) {
      if (isWanted(token)) drawHud(token);
    }
  });

  Hooks.on("updateToken", (document) => {
    const token = document.object;
    if (token && isWanted(token)) drawHud(token);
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
