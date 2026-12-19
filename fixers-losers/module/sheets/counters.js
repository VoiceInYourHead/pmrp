/**
 * Блок «Противодействие» для листа персонажа.
 *
 * Карточка устроена так же, как карточка атаки (см. attacks.js), но без урона, цены в Свете и кнопки
 * столкновения; вместо типа урона — тип противодействия (Уклонение, Блок, Выпад). Триггеры используются
 * те же, что и у атак. Выполнена в синих цветах (styles/counters.css).
 */

import { buildTriggerViews, acceptsTriggers } from "./triggers.js";
import { DEFAULT_ITEM_IMG } from "./attacks.js";

/**
 * Подготовить context.counterViews для шаблона parts/counters.html.
 * Требует, чтобы в context уже были counters.
 */
export function prepareCounters(sheet, context) {
  const cfg = CONFIG.FIXERSLOSERS;
  const counters = context.counters ?? [];

  // Какие карточки раскрыты — хранится в листе, чтобы перерисовка их не сворачивала
  const expanded = (sheet._expandedCounters ??= new Set());
  const existing = new Set(counters.map((counter) => counter._id));
  for (const id of [...expanded]) if (!existing.has(id)) expanded.delete(id);

  context.counterViews = counters.map((counter) => {
    const system = counter.system ?? {};
    const type = cfg.counterTypes[system.counterType] ? system.counterType : "dodge";
    const hasImg = !!counter.img && counter.img !== DEFAULT_ITEM_IMG;

    return {
      id: counter._id,
      name: counter.name,
      img: hasImg ? counter.img : "",
      typeLabel: cfg.counterTypes[type],
      typeIcon: cfg.uiIcon(type),
      description: system.description || "",
      triggerViews: buildTriggerViews(counter, sheet._expandedTriggerFields ?? new Set()),
      triggerOwnerId: counter._id,
      triggerAllowAdd: acceptsTriggers({ type: "counter" }),
      expanded: expanded.has(counter._id)
    };
  });
}
