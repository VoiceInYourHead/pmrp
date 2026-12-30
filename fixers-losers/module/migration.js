/**
 * Миграции данных.
 *
 *  - Старые статус-эффекты (массив в данных актёра) переносятся в предметы типа "status".
 *  - Модификаторы снаряжения (класс удалён) превращаются в триггеры снаряжения.
 *  - Предметы удалённых классов («species», «modifier»), оставшиеся в мире, удаляются.
 *
 * Все миграции безопасны для повторного запуска.
 */

import { DEFAULT_STATUS_ICON } from "./sheets/statuses.js";

/* -------------------------------------------- */
/*  Статус-эффекты                              */
/* -------------------------------------------- */

async function migrateActor(actor) {
  const legacy = actor.system?.statuses;
  if (!Array.isArray(legacy) || !legacy.length) return 0;

  const items = legacy.map((status) => ({
    name: String(status.name || "Статус"),
    type: "status",
    img: status.icon || DEFAULT_STATUS_ICON,
    system: {
      count: Number(status.count) || 0,
      description: String(status.description ?? "")
    }
  }));

  // flSilent: перенос не должен вызывать всплывающие надписи «Получил: ...»
  await actor.createEmbeddedDocuments("Item", items, { flSilent: true });
  await actor.update({ "system.statuses": [] });

  return items.length;
}

export async function migrateLegacyStatuses() {
  // Выполняет только один (активный) ГМ, чтобы не создать дубли
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

  let total = 0;

  // Актёры мира (включая связанные токены)
  for (const actor of game.actors) {
    if (!["character", "npc"].includes(actor.type)) continue;
    try {
      total += await migrateActor(actor);
    } catch (error) {
      console.error(`Fixers-Losers | Не удалось перенести статусы актёра ${actor.name}`, error);
    }
  }

  // Токены без привязки к актёру (у них собственные данные)
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      if (!["character", "npc"].includes(token.actor.type)) continue;
      try {
        total += await migrateActor(token.actor);
      } catch (error) {
        console.error(`Fixers-Losers | Не удалось перенести статусы токена ${token.name}`, error);
      }
    }
  }

  if (total > 0) {
    console.log(`Fixers-Losers | Перенесено статус-эффектов в предметы: ${total}`);
    ui.notifications.info(`Fixers-Losers: статус-эффекты (${total}) преобразованы в предметы.`);
  }
}

/* -------------------------------------------- */
/*  Модификаторы снаряжения -> триггеры          */
/* -------------------------------------------- */

/**
 * Класс «Модификатор предмета» удалён: снаряжение теперь хранит обычные триггеры. Старые модификаторы
 * ({ name, cost, description }) превращаются в триггеры. Если описание было записано старой миграцией
 * в виде строк «Условие: …» и «Эффект: …», они возвращаются в соответствующие поля, иначе весь текст
 * становится эффектом.
 */
function modifierToTrigger(modifier) {
  const text = String(modifier?.description ?? "");
  let condition = "";
  let effect = text;

  const match = text.match(/^Условие:\s*([\s\S]*?)(?:\n+Эффект:\s*([\s\S]*))?$/);
  if (match) {
    condition = (match[1] ?? "").trim();
    effect = (match[2] ?? "").trim();
  } else if (/^Эффект:\s*/.test(text)) {
    effect = text.replace(/^Эффект:\s*/, "").trim();
  }

  return {
    name: String(modifier?.name || "Триггер"),
    cost: Math.max(0, Math.floor(Number(modifier?.cost) || 0)),
    condition,
    effect,
    sourceUuid: modifier?.sourceUuid ?? ""
  };
}

function legacyEquipmentUpdate(system) {
  const modifiers = system?.modifiers;
  if (!Array.isArray(modifiers)) return null;

  const existing = Array.isArray(system.triggers) ? system.triggers : [];
  return {
    "system.triggers": [...existing, ...modifiers.map(modifierToTrigger)],
    "system.-=modifiers": null
  };
}

async function migrateEquipmentItem(item) {
  const update = legacyEquipmentUpdate(item.system);
  if (!update) return 0;
  await item.update(update, { flSilent: true });
  return update["system.triggers"].length ? 1 : 0;
}

export async function migrateEquipmentModifiers() {
  // Снаряжение, созданное из старых данных (например, перетащенное из прежнего компендиума), конвертируем на лету
  Hooks.on("preCreateItem", (item) => {
    if (item.type !== "equipment") return;
    const update = legacyEquipmentUpdate(item.system);
    if (update) item.updateSource(update);
  });

  // Остальное выполняет только один (активный) ГМ, чтобы не создать дубли
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

  let total = 0;
  const run = async (item) => {
    try {
      total += await migrateEquipmentItem(item);
    } catch (error) {
      console.error(`Fixers-Losers | Не удалось перенести модификаторы снаряжения ${item.name}`, error);
    }
  };

  for (const item of game.items) if (item.type === "equipment") await run(item);

  for (const actor of game.actors) {
    for (const item of actor.items) if (item.type === "equipment") await run(item);
  }

  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      for (const item of token.actor.items) if (item.type === "equipment") await run(item);
    }
  }

  // Компендиум снаряжения (если он не заблокирован)
  const pack = game.packs.get("fixers-losers.equipment");
  if (pack && !pack.locked) {
    try {
      for (const item of await pack.getDocuments()) if (item.type === "equipment") await run(item);
    } catch (error) {
      console.error("Fixers-Losers | Не удалось обработать компендиум снаряжения", error);
    }
  }

  if (total > 0) {
    console.log(`Fixers-Losers | Снаряжения с модификаторами, превращёнными в триггеры: ${total}`);
    ui.notifications.info(`Fixers-Losers: модификаторы снаряжения (${total} предм.) превращены в триггеры.`);
  }
}

/* -------------------------------------------- */
/*  Удалённые классы предметов                   */
/* -------------------------------------------- */

/**
 * Типы предметов, которых больше нет в системе. Предметы этих типов, оставшиеся в мире, Foundry считает
 * недействительными: здесь они удаляются.
 *  - «species» заменён на «Вид» (race);
 *  - «modifier» удалён: триггеры теперь добавляются прямо в снаряжение.
 */
const LEGACY_ITEM_TYPES = {
  species: "Вид (старый)",
  modifier: "Модификатор предмета"
};

export async function removeLegacyItemTypes() {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

  const removed = {};
  const count = (type, n) => { removed[type] = (removed[type] ?? 0) + n; };

  /** Недействительные предметы коллекции, чей исходный тип входит в список удалённых */
  const legacyIds = (collection) => {
    const result = [];
    for (const id of collection.invalidDocumentIds ?? []) {
      try {
        const type = collection.getInvalid?.(id)?._source?.type;
        if (!type || LEGACY_ITEM_TYPES[type]) result.push({ id, type: type ?? "species" });
      } catch (error) {
        result.push({ id, type: "species" });
      }
    }
    return result;
  };

  // Предметы мира
  try {
    const found = legacyIds(game.items);
    if (found.length) {
      await Item.deleteDocuments(found.map((entry) => entry.id));
      for (const entry of found) count(entry.type, 1);
    }
  } catch (error) {
    console.error("Fixers-Losers | Не удалось удалить предметы старых типов из мира", error);
  }

  // Предметы у персонажей и НПС
  for (const actor of game.actors) {
    try {
      const found = legacyIds(actor.items);
      if (found.length) {
        await actor.deleteEmbeddedDocuments("Item", found.map((entry) => entry.id));
        for (const entry of found) count(entry.type, 1);
      }
      // Устаревшее текстовое поле «Вид» в биографии
      if (actor.type === "character" && actor.system?.biography && "species" in actor.system.biography) {
        await actor.update({ "system.biography.-=species": null });
      }
    } catch (error) {
      console.error(`Fixers-Losers | Не удалось очистить данные старых типов у ${actor.name}`, error);
    }
  }

  for (const [type, n] of Object.entries(removed)) {
    console.log(`Fixers-Losers | Удалено предметов старого типа «${type}»: ${n}`);
    const hint = type === "modifier"
      ? "Их содержимое в снаряжении сохранено как триггеры."
      : "Вместо них используйте новый класс «Вид».";
    ui.notifications.info(`Fixers-Losers: удалены предметы старого класса «${LEGACY_ITEM_TYPES[type] ?? type}» (${n}). ${hint}`);
  }
}

/** Создать противодействие персонажам, у которых его ещё нет (выполняет только мастер) */
export async function ensureCounters() {
  if (game.users.activeGM?.id !== game.user.id) return;
  for (const actor of game.actors) await actor.ensureCounter();
}
