/**
 * Миграция старых статус-эффектов.
 *
 * Раньше статусы хранились массивом в данных актёра (actor.system.statuses).
 * Теперь это предметы типа "status". При запуске мира активный ГМ переносит
 * все старые статусы в предметы и очищает старый массив. Миграция безопасна
 * для повторного запуска: когда массив пуст, делать нечего.
 */

import { DEFAULT_STATUS_ICON } from "./sheets/statuses.js";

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
/*  Триггеры снаряжения -> модификаторы          */
/* -------------------------------------------- */

/**
 * Раньше у реактивного снаряжения были триггеры (условие + эффект). Теперь у ключевого снаряжения
 * вместо них модификаторы с одним полем описания, а триггеры есть только у атак.
 * Старые триггеры переносятся в модификаторы: условие и эффект попадают в описание.
 */
function legacyEquipmentUpdate(system) {
  const triggers = system?.triggers;
  if (!Array.isArray(triggers) || !triggers.length) return null;

  const converted = triggers.map((trigger) => ({
    name: String(trigger?.name || "Модификатор"),
    cost: Math.max(0, Math.floor(Number(trigger?.cost) || 0)),
    description: [
      trigger?.condition ? `Условие: ${trigger.condition}` : "",
      trigger?.effect ? `Эффект: ${trigger.effect}` : ""
    ].filter(Boolean).join("\n"),
    sourceUuid: ""
  }));
  const existing = Array.isArray(system.modifiers) ? system.modifiers : [];

  return { "system.modifiers": [...existing, ...converted], "system.-=triggers": null };
}

async function migrateEquipmentItem(item) {
  const update = legacyEquipmentUpdate(item.system);
  if (!update) return 0;
  await item.update(update, { flSilent: true });
  return 1;
}

export async function migrateEquipmentTriggers() {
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
      console.error(`Fixers-Losers | Не удалось перенести триггеры снаряжения ${item.name}`, error);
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
    console.log(`Fixers-Losers | Триггеров снаряжения перенесено в модификаторы: ${total} предметов`);
    ui.notifications.info(`Fixers-Losers: триггеры снаряжения (${total}) превращены в модификаторы.`);
  }
}

/* -------------------------------------------- */
/*  Удаление старого класса species              */
/* -------------------------------------------- */

/**
 * Старый тип предмета «species» удалён из системы вместе с компендиумом (его заменил «Вид» — race).
 * Предметы этого типа, оставшиеся в мире, Foundry считает недействительными: здесь они удаляются.
 * Заодно убирается устаревшее поле «Вид» из биографии персонажей.
 */
export async function removeLegacySpecies() {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

  let removed = 0;
  const isSpecies = (collection, id) => {
    try {
      const source = collection.getInvalid?.(id)?._source;
      return !source || source.type === "species";
    } catch (error) {
      return true;
    }
  };

  // Предметы мира
  try {
    const ids = [...(game.items.invalidDocumentIds ?? [])].filter((id) => isSpecies(game.items, id));
    if (ids.length) {
      await Item.deleteDocuments(ids);
      removed += ids.length;
    }
  } catch (error) {
    console.error("Fixers-Losers | Не удалось удалить предметы старого вида из мира", error);
  }

  // Предметы у персонажей и НПС
  for (const actor of game.actors) {
    try {
      const ids = [...(actor.items.invalidDocumentIds ?? [])].filter((id) => isSpecies(actor.items, id));
      if (ids.length) {
        await actor.deleteEmbeddedDocuments("Item", ids);
        removed += ids.length;
      }
      // Устаревшее текстовое поле «Вид» в биографии
      if (actor.type === "character" && actor.system?.biography && "species" in actor.system.biography) {
        await actor.update({ "system.biography.-=species": null });
      }
    } catch (error) {
      console.error(`Fixers-Losers | Не удалось очистить данные старого вида у ${actor.name}`, error);
    }
  }

  if (removed > 0) {
    console.log(`Fixers-Losers | Удалено предметов старого типа «species»: ${removed}`);
    ui.notifications.info(`Fixers-Losers: удалены предметы старого типа «Вид» (${removed}). Вместо них используйте новый класс «Вид».`);
  }
}
