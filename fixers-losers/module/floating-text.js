/**
 * Всплывающие надписи над токенами.
 *
 *  - Изменения ресурсов (здоровье, свет, рвение, выгорание, истощение, травмы, разум,
 *    количество статус-эффектов) определяются автоматически по diff обновления актёра,
 *    поэтому надпись появляется откуда бы ни пришло изменение (лист, столкновение, отдых...).
 *  - Действия без изменения данных («использовал предмет», вывод в чат) показываются через
 *    announceUse(), которая рассылает надпись всем клиентам по сокету системы.
 *  - Получение и потеря предметов — по хукам createItem / deleteItem.
 */

import { SOCKET_NAMESPACE, emitSocketMessage } from "./socket.js";

const COLORS = {
  good: "#8dff9a",
  bad: "#ff6b5b",
  light: "#ffd84a",
  neutral: "#ffffff"
};

/**
 * Отслеживаемые ресурсы актёра.
 * up — окраска надписи при росте значения («good» — полезно, «bad» — вредно).
 */
const TRACKED = [
  { path: "health.value", label: "Здоровье", up: "good" },
  { path: "light.value", label: "Свет", up: "light", maxPath: "light.max", maxLabel: "Свет (макс.)" },
  { path: "zeal.value", label: "Рвение", up: "good", maxPath: "zeal.max", maxLabel: "Рвение (лимит)" },
  { path: "burnout.value", label: "Выгорание", up: "bad", maxPath: "burnout.max", maxLabel: "Выгорание (лимит)" },
  { path: "exhaustion.value", label: "Истощение", up: "bad" },
  { path: "health.trauma", label: "Травма", up: "bad" },
  { path: "sanity.value", label: "Разум", up: "good" }
];

/** Защита от дублей: одна и та же надпись над одним токеном не чаще раза в 150 мс */
const recent = new Map();

/* -------------------------------------------- */
/*  Определение изменений                       */
/* -------------------------------------------- */

function signed(delta) {
  return delta > 0 ? `+${delta}` : `-${Math.abs(delta)}`;
}

function colorFor(delta, up) {
  const positive = delta > 0;
  if (up === "bad") return positive ? COLORS.bad : COLORS.good;
  if (up === "light") return positive ? COLORS.light : COLORS.neutral;
  return positive ? COLORS.good : COLORS.bad;
}

/**
 * Сравнить системные данные актёра (до обновления) с изменениями.
 * @param {object} oldSystem  actor.system до обновления
 * @param {object} changes    Изменения system (в развёрнутом виде)
 * @returns {{text:string,color:string}[]}
 */
function diffSystem(oldSystem, changes) {
  const items = [];
  const get = (obj, path) => foundry.utils.getProperty(obj, path);

  for (const entry of TRACKED) {
    const next = get(changes, entry.path);
    if (next !== undefined && next !== null) {
      const delta = (Number(next) || 0) - (Number(get(oldSystem, entry.path)) || 0);
      if (delta !== 0) {
        items.push({ text: `${signed(delta)} ${entry.label}`, color: colorFor(delta, entry.up) });
        continue;
      }
    }

    if (entry.maxPath) {
      const nextMax = get(changes, entry.maxPath);
      if (nextMax !== undefined && nextMax !== null) {
        const delta = (Number(nextMax) || 0) - (Number(get(oldSystem, entry.maxPath)) || 0);
        if (delta !== 0) {
          items.push({ text: `${signed(delta)} ${entry.maxLabel}`, color: COLORS.neutral });
        }
      }
    }
  }

  return items;
}

/** Надпись об изменении количества статус-эффекта */
function statusDeltaItem(name, delta) {
  return {
    text: `${signed(delta)} ${name}`,
    color: delta > 0 ? COLORS.bad : COLORS.good
  };
}

/* -------------------------------------------- */
/*  Показ                                       */
/* -------------------------------------------- */

/** Ссылка на токены актёра, пригодная для передачи через сокет */
function refFor(actor) {
  if (actor?.isToken) {
    return { actorId: actor.id, sceneId: actor.token?.parent?.id, tokenId: actor.token?.id };
  }
  return { actorId: actor?.id };
}

function resolveTokens(ref) {
  if (!ref || !canvas?.ready) return [];

  if (ref.tokenId) {
    if (canvas.scene?.id !== ref.sceneId) return [];
    const token = canvas.tokens.get(ref.tokenId);
    return token ? [token] : [];
  }

  const actor = game.actors.get(ref.actorId);
  return actor ? actor.getActiveTokens() : [];
}

function popup(token, text, color) {
  const size = canvas.dimensions?.size ?? 100;
  canvas.interface.createScrollingText({ x: token.center.x, y: token.y }, text, {
    anchor: CONST.TEXT_ANCHOR_POINTS.TOP,
    direction: CONST.TEXT_ANCHOR_POINTS.TOP,
    fontSize: Math.max(22, Math.round(size * 0.28)),
    fill: color,
    stroke: 0x000000,
    strokeThickness: 5,
    jitter: 0.15,
    duration: 2400
  });
}

/** Показать надписи над токенами по ссылке (только локально) */
function showByRef(ref, items) {
  const tokens = resolveTokens(ref).filter((token) => token.visible);
  if (!tokens.length || !items?.length) return;

  const now = Date.now();
  for (const [key, time] of recent) if (now - time > 1000) recent.delete(key);

  for (const token of tokens) {
    let delay = 0;
    for (const item of items) {
      const text = String(item.text ?? "").slice(0, 80);
      if (!text) continue;

      const key = `${token.id}|${text}`;
      if (recent.has(key) && now - recent.get(key) < 150) continue;
      recent.set(key, now);

      setTimeout(() => popup(token, text, item.color ?? COLORS.neutral), delay);
      delay += 350;
    }
  }
}

/**
 * Показать надпись над токеном актёра у ВСЕХ клиентов.
 * Для действий, которые не меняют данные актёра: использование предмета, вывод в чат и т.п.
 * @param {Actor} actor
 * @param {string} text
 * @param {string} [color]
 */
export function announce(actor, text, color = COLORS.neutral) {
  if (!actor || !text || typeof actor.getActiveTokens !== "function") return;

  const ref = refFor(actor);
  const items = [{ text, color }];

  showByRef(ref, items);
  emitSocketMessage("floatText", { ref, items });
}

/** «Использовал: [Название]» */
export function announceUse(actor, name) {
  announce(actor, `Использовал: ${name}`);
}

/* -------------------------------------------- */
/*  Хуки                                        */
/* -------------------------------------------- */

export function registerFloatingTextHooks() {
  const isTracked = (actor) => actor && ["character", "npc"].includes(actor.type);

  // --- Изменения ресурсов актёра (мировые и связанные токены) ---
  Hooks.on("preUpdateActor", (actor, changes, options) => {
    if (!isTracked(actor)) return;
    const system = foundry.utils.expandObject(changes).system;
    if (!system) return;

    const items = diffSystem(actor.system, system);
    if (items.length) options.flFloat = items;
  });

  Hooks.on("updateActor", (actor, changes, options) => {
    if (!options?.flFloat?.length) return;
    showByRef(refFor(actor), options.flFloat);
  });

  // --- Токены без привязки к актёру: изменения приходят как delta токена ---
  Hooks.on("preUpdateToken", (document, changes, options) => {
    if (document.isLinked || !isTracked(document.actor)) return;
    const system = foundry.utils.expandObject(changes).delta?.system;
    if (!system) return;

    const items = diffSystem(document.actor.system, system);
    if (items.length) options.flFloatToken = items;
  });

  Hooks.on("updateToken", (document, changes, options) => {
    if (!options?.flFloatToken?.length) return;
    showByRef({ actorId: document.actorId, sceneId: document.parent?.id, tokenId: document.id }, options.flFloatToken);
  });

  // --- Получение и потеря предметов ---
  Hooks.on("createItem", (item, options) => {
    if (options?.flSilent || !isTracked(item.parent)) return;

    // Статус-эффект: если появился с количеством, показываем «+N Название» (пустой не показываем)
    if (item.type === "status") {
      const count = Number(item.system.count) || 0;
      if (count > 0) showByRef(refFor(item.parent), [statusDeltaItem(item.name, count)]);
      return;
    }

    showByRef(refFor(item.parent), [{ text: `Получил: ${item.name}`, color: COLORS.neutral }]);
  });

  Hooks.on("deleteItem", (item, options) => {
    if (options?.flSilent || !isTracked(item.parent)) return;

    if (item.type === "status") {
      const count = Number(item.system.count) || 0;
      if (count > 0) showByRef(refFor(item.parent), [statusDeltaItem(item.name, -count)]);
      return;
    }

    showByRef(refFor(item.parent), [{ text: `Потерял: ${item.name}`, color: COLORS.neutral }]);
  });

  // --- Изменение количества статус-эффекта ---
  Hooks.on("preUpdateItem", (item, changes, options) => {
    if (item.type !== "status" || !isTracked(item.parent)) return;

    const next = foundry.utils.getProperty(foundry.utils.expandObject(changes), "system.count");
    if (next === undefined || next === null) return;

    const delta = (Number(next) || 0) - (Number(item.system.count) || 0);
    if (delta !== 0) options.flFloatStatus = [statusDeltaItem(item.name, delta)];
  });

  Hooks.on("updateItem", (item, changes, options) => {
    if (!options?.flFloatStatus?.length || !isTracked(item.parent)) return;
    showByRef(refFor(item.parent), options.flFloatStatus);
  });
}

/** Приём надписей, разосланных другими клиентами (вызывается в ready) */
export function bindFloatingTextSocket() {
  if (!game.socket) return;

  game.socket.on(SOCKET_NAMESPACE, (data) => {
    if (!data || data.type !== "floatText") return;
    if (data.senderId === game.user.id) return;
    if (!Array.isArray(data.items)) return;

    showByRef(data.ref, data.items.slice(0, 8).map((item) => ({
      text: String(item?.text ?? ""),
      color: typeof item?.color === "string" ? item.color : COLORS.neutral
    })));
  });
}
