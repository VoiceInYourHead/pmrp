/**
 * Общие помощники для блоков ресурсов (Здоровье, Свет, Травмы, Истощение)
 * на листах персонажа и НПС.
 */

/** Количество ячеек в колонках/полосках Света и Рвения (доступные + недоступные) */
export const RESOURCE_SLOTS = 10;

/** Количество секций в полосках травм и истощения */
export const TRAUMA_SLOTS = 9;
export const EXHAUSTION_SLOTS = 9;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Ячейки полоски: заполненные (текущее значение), пустые (доступны, но не заполнены — до лимита)
 * и заблокированные (выше лимита). Индексы идут от 1.
 */
export function buildCells(value, max) {
  const available = clamp(Number(max) || 0, 0, RESOURCE_SLOTS);
  const filled = clamp(Number(value) || 0, 0, available);
  return Array.from({ length: RESOURCE_SLOTS }, (_, i) => ({
    index: i + 1,
    state: i < filled ? "filled" : (i < available ? "empty" : "locked")
  }));
}

/** Секции полоски (травмы / истощение) */
export function buildSegments(value, slots) {
  const filled = Number(value) || 0;
  return Array.from({ length: slots }, (_, i) => ({
    index: i + 1,
    filled: i < filled
  }));
}

/**
 * Данные блока здоровья для шаблонов (общая полоска, отдельные полоски, травмы).
 * Дополняет переданный context.
 */
export function prepareHealthView(context) {
  const { health } = context.system;
  const max = Number(health.max) || 0;

  context.healthPercentage = max > 0 ? (health.value / max) * 100 : 0;

  context.healthStrips = [];
  for (let i = 0; i < health.strips; i++) {
    const stripMin = i * health.perStrip;
    const stripCurrent = Math.max(0, Math.min(health.perStrip, health.value - stripMin));

    context.healthStrips.push({
      index: i,
      max: health.perStrip,
      current: stripCurrent,
      percentage: (stripCurrent / health.perStrip) * 100,
      empty: stripCurrent === 0
    });
  }

  context.traumaCells = buildSegments(health.trauma, TRAUMA_SLOTS);
}

/**
 * Кнопки +/- общих ресурсов (здоровье, полоски, свет).
 * @returns {Promise<boolean>} true, если ресурс обработан
 */
export async function handleSharedResourceControl(actor, resource, action, amount) {
  const system = actor.system;

  switch (resource) {
    case "health":
      if (action === "increase") await actor.healDamage(amount);
      else if (action === "decrease") await actor.takeDamage(amount, "Ручная правка здоровья", { ignoreBurnout: true });
      return true;

    case "health-strips": {
      const currentStrips = system.health.strips || 3;
      const currentPerStrip = system.health.perStrip || 10;
      const newStrips = action === "increase"
        ? Math.min(10, currentStrips + amount)
        : Math.max(1, currentStrips - amount);
      await actor.update({
        "system.health.strips": newStrips,
        "system.health.max": newStrips * currentPerStrip,
        "system.health.value": Math.min(system.health.value, newStrips * currentPerStrip)
      });
      return true;
    }

    case "health-perstrip": {
      const strips = system.health.strips || 3;
      const perStrip = system.health.perStrip || 10;
      // Верхнего предела на здоровье одной полоски нет; нижний — 5
      const newPerStrip = action === "increase"
        ? perStrip + amount
        : Math.max(5, perStrip - amount);
      await actor.update({
        "system.health.perStrip": newPerStrip,
        "system.health.max": strips * newPerStrip,
        "system.health.value": Math.min(system.health.value, strips * newPerStrip)
      });
      return true;
    }

    case "light": {
      const newLight = action === "increase"
        ? Math.min(system.light.max, system.light.value + amount)
        : Math.max(0, system.light.value - amount);
      await actor.update({ "system.light.value": newLight });
      return true;
    }

    case "light-max": {
      const currentLightMax = system.light.max || 5;
      const newLightMax = action === "increase"
        ? Math.min(10, currentLightMax + amount)
        : Math.max(1, currentLightMax - amount);
      await actor.update({
        "system.light.max": newLightMax,
        "system.light.value": Math.min(system.light.value, newLightMax)
      });
      return true;
    }
  }

  return false;
}

/**
 * Клик по ячейке Света / Травм / Истощения. Заполненные ячейки идут подряд от начала:
 * клик по пустой заполняет всё до неё, клик по заполненной очищает её и всё после неё.
 * @returns {Promise<boolean>} true, если ресурс обработан
 */
export async function handleSharedCellClick(actor, resource, index) {
  const system = actor.system;

  switch (resource) {
    case "light": {
      const current = system.light.value;
      const target = index <= current ? index - 1 : index;
      await actor.update({ "system.light.value": clamp(target, 0, system.light.max) });
      return true;
    }

    case "trauma": {
      const current = Number(system.health.trauma) || 0;
      const target = index <= current ? index - 1 : index;
      await actor.update({ "system.health.trauma": clamp(target, 0, TRAUMA_SLOTS) });
      return true;
    }

    case "exhaustion": {
      const current = Number(system.exhaustion?.value) || 0;
      const target = index <= current ? index - 1 : index;
      await actor.update({ "system.exhaustion.value": clamp(target, 0, EXHAUSTION_SLOTS) });
      return true;
    }
  }

  return false;
}
