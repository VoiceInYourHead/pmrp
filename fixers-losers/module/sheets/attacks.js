/**
 * Общий блок «Атаки» для листов персонажа и НПС.
 *
 * Карточка атаки (по концепту):
 *   [Картинка?] | Название          | Тип атаки | Урон
 *               | Описание? + коины |           | Цена в Свете
 * При нажатии на карточку она раскрывается: справа появляются кнопки
 * «Начать столкновение» / «Редактировать» / «Удалить», а если к атаке привязан
 * предмет — под карточкой показываются его данные (без кнопок правки/удаления).
 *
 * Привязка берётся из system.linkedEquipment (название или ID снаряжения актёра).
 * Данные предмета читаются при каждой отрисовке, поэтому блок исчезает сам,
 * когда поле очищено или предмет удалён.
 */

/** Картинка по умолчанию у новых предметов в Foundry — считаем, что картинки нет */
const DEFAULT_ITEM_IMG = "icons/svg/item-bag.svg";

const SLOT_LABELS = {
  armor: "Одежда",
  weapon: "Оружие",
  special: "Спец-предмет",
  species: "Видовое",
  custom: "Пользовательский"
};

/**
 * Найти привязанное снаряжение по ID или по названию (без учёта регистра и пробелов по краям).
 * @param {string} link
 * @param {object[]} equipment  Снаряжение актёра (plain-объекты)
 * @returns {object|null}
 */
function findLinkedEquipment(link, equipment) {
  const key = String(link ?? "").trim();
  if (!key) return null;
  const lower = key.toLowerCase();
  return equipment.find(e => e._id === key)
    ?? equipment.find(e => String(e.name ?? "").trim().toLowerCase() === lower)
    ?? null;
}

/** Данные привязанного снаряжения для шаблона */
function buildLinked(item) {
  if (!item) return null;
  const system = item.system ?? {};
  const reactive = system.equipmentType === "reactive";
  const slotKey = system.slotType;

  return {
    id: item._id,
    name: item.name,
    isReactive: reactive,
    typeLabel: reactive ? "Реактивное" : "Мгновенное",
    description: system.description || "",
    slotLabel: reactive ? (SLOT_LABELS[slotKey] ?? slotKey ?? "Не указан") : "",
    triggers: (system.triggers ?? []).map(t => ({
      name: t.name,
      cost: t.cost,
      condition: t.condition,
      effect: t.effect
    }))
  };
}

/** Список цветов коинов атаки (каждый цвет повторяется столько раз, сколько коинов) */
function buildCoins(coins) {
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
 * Требует, чтобы в context уже были attacks и equipment.
 */
export function prepareAttacks(sheet, context) {
  const cfg = CONFIG.FIXERSLOSERS;
  const attacks = context.attacks ?? [];
  const equipment = context.equipment ?? [];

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
      linked: buildLinked(findLinkedEquipment(system.linkedEquipment, equipment)),
      expanded: expanded.has(attack._id)
    };
  });
}

/**
 * Раскрытие/сворачивание карточки по клику.
 * Кнопки действий используют классы .attack-roll / .item-edit / .item-delete,
 * поэтому их обработчики остаются прежними (в самих листах).
 */
export function activateAttackListeners(sheet, html) {
  html.find(".fl-attack-card").on("click", event => {
    const wrapper = event.currentTarget.closest(".fl-attack");
    if (!wrapper) return;

    const isOpen = wrapper.classList.toggle("expanded");
    const expanded = (sheet._expandedAttacks ??= new Set());
    if (isOpen) expanded.add(wrapper.dataset.itemId);
    else expanded.delete(wrapper.dataset.itemId);
  });
}
