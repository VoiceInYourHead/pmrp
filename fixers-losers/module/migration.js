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
