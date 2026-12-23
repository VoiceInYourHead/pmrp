/**
 * Общий блок «Атаки» для листов персонажа и НПС.
 *
 * Карточка атаки (по концепту):
 *   [Картинка?] | Название          | Тип атаки | Урон
 *               | Описание? + коины |           | Цена в Свете
 * При нажатии на карточку она раскрывается: справа появляются кнопки
 * «Редактировать» / «Вывести в чат» / «Удалить», а под карточкой
 * показываются триггеры атаки (их можно править прямо там).
 * Столкновение с листа не запускается: атаку выбирают на токене (см. token-attacks.js).
 */

import { buildTriggerViews, acceptsTriggers } from "./triggers.js";

/** Картинка по умолчанию у новых предметов в Foundry — считаем, что картинки нет */
export const DEFAULT_ITEM_IMG = "icons/svg/item-bag.svg";

/** Список цветов коинов атаки (каждый цвет повторяется столько раз, сколько коинов) */
export function buildCoins(coins) {
  const order = Object.keys(CONFIG.FIXERSLOSERS.coinColors);
  const list = [];
  for (const color of order) {
    const count = Math.max(0, Math.floor(Number(coins?.[color]) || 0));
    for (let i = 0; i < count; i++) list.push(color);
  }
  return list;
}

/**
 * Подготовить context.attackViews для шаблона parts/attacks.html.
 * Требует, чтобы в context уже были attacks.
 */
export function prepareAttacks(sheet, context) {
  const cfg = CONFIG.FIXERSLOSERS;
  const attacks = context.attacks ?? [];

  // Какие карточки раскрыты — хранится в листе, чтобы перерисовка их не сворачивала
  const expanded = (sheet._expandedAttacks ??= new Set());
  const existing = new Set(attacks.map(a => a._id));
  for (const id of [...expanded]) if (!existing.has(id)) expanded.delete(id);

  context.attackViews = attacks.map(attack => {
    const system = attack.system ?? {};
    const type = system.damageType;
    const hasImg = !!attack.img && attack.img !== DEFAULT_ITEM_IMG;

    return {
      id: attack._id,
      name: attack.name,
      img: hasImg ? attack.img : "",
      typeLabel: cfg.damageTypes[type] ?? type ?? "",
      typeIcon: cfg.uiIcon(["slash", "pierce", "blunt"].includes(type) ? type : "attack"),
      damage: system.damage ?? 0,
      cost: system.calculatedCost ?? system.light ?? 0,
      description: system.description || "",
      coins: buildCoins(system.coins),
      triggerViews: buildTriggerViews(attack, sheet._expandedTriggerFields ?? new Set()),
      triggerOwnerId: attack._id,
      triggerAllowAdd: acceptsTriggers({ type: "attack" }),
      expanded: expanded.has(attack._id)
    };
  });
}

/**
 * Раскрытие/сворачивание карточки по клику.
 * Кнопки действий используют классы .item-edit / .item-delete,
 * поэтому их обработчики остаются прежними (в самих листах).
 */
export function activateAttackListeners(sheet, html) {
  html.find(".fl-attack-card").on("click", event => {
    // Клики внутри блока триггеров (правка, кнопки) не должны сворачивать карточку
    if (event.target.closest?.(".fl-triggers")) return;
    const wrapper = event.currentTarget.closest(".fl-attack");
    if (!wrapper) return;

    const isOpen = wrapper.classList.toggle("expanded");
    // Карточки противодействий хранят раскрытость отдельно от атак
    const expanded = wrapper.classList.contains("fl-counter")
      ? (sheet._expandedCounters ??= new Set())
      : (sheet._expandedAttacks ??= new Set());
    if (isOpen) expanded.add(wrapper.dataset.itemId);
    else expanded.delete(wrapper.dataset.itemId);
  });
}
