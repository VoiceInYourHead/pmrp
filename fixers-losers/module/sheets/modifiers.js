/**
 * Модификаторы предметов: карточки, создание, редактирование, вывод в чат и перетаскивание.
 *
 * Модификатор как предмет (Item типа "modifier") хранится в компендиуме или в мире. Когда его
 * добавляют в ключевое снаряжение, в `system.modifiers` этого снаряжения кладётся копия
 * ({ name, cost, description, sourceUuid }). Так модификатор остаётся рабочим, даже если оригинал
 * в компендиуме потом изменят или удалят.
 *
 * Устроено так же, как триггеры атак (см. triggers.js), но у модификатора вместо пары
 * «условие / эффект» одно большое поле описания.
 */

import { getDragData } from "./triggers.js";

/** После скольких символов (или переносов строк) описание сворачивается до нажатия на стрелку */
const LONG_TEXT_LENGTH = 180;

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const isLong = (text) => String(text ?? "").length > LONG_TEXT_LENGTH || String(text ?? "").split("\n").length > 4;

/** Пустой модификатор со значениями по умолчанию */
export function newModifier(data = {}) {
  return { name: "Новый модификатор", cost: 1, description: "", sourceUuid: "", ...data };
}

/** Копия модификатора-предмета для вложения в снаряжение */
export function modifierFromItem(item) {
  return newModifier({
    name: item.name,
    cost: Math.max(0, Math.floor(Number(item.system?.cost) || 0)),
    description: item.system?.description ?? "",
    sourceUuid: item.uuid ?? ""
  });
}

/** Модификаторы можно добавлять только в ключевое снаряжение */
export function acceptsModifiers(item) {
  return !!item && item.type === "equipment" && item.system?.equipmentType === "reactive";
}

/**
 * Данные карточек модификаторов для шаблона.
 * @param {Set<string>} [expanded]  Какие описания раскрыты (ключи "<id>:<индекс>")
 */
export function buildModifierViews(item, expanded = new Set()) {
  const ownerId = item?._id ?? item?.id ?? "";
  return (item?.system?.modifiers ?? []).map((modifier, index) => ({
    index,
    ownerId,
    name: modifier.name || "Модификатор",
    cost: Math.max(0, Math.floor(Number(modifier.cost) || 0)),
    description: modifier.description ?? "",
    long: isLong(modifier.description),
    open: expanded.has(`${ownerId}:${index}`),
    fromCompendium: !!modifier.sourceUuid
  }));
}

/** Суммарная стоимость модификаторов предмета */
export function modifiersTotalCost(modifiers) {
  return (modifiers ?? []).reduce((sum, modifier) => sum + Math.max(0, Math.floor(Number(modifier?.cost) || 0)), 0);
}

/** Сообщение в чат с одним модификатором */
export async function postModifierToChat(modifier, ownerItem) {
  const cost = Math.max(0, Math.floor(Number(modifier.cost) || 0));
  let html = `<div class="fixers-losers-chat modifier-card">`;
  html += `<h3>${escapeHtml(modifier.name)} <span class="modifier-cost">(${cost} п.)</span></h3>`;
  if (ownerItem?.name) html += `<p class="modifier-owner"><strong>Предмет:</strong> ${escapeHtml(ownerItem.name)}</p>`;
  if (modifier.description) html += `<p>${escapeHtml(modifier.description).replace(/\n/g, "<br>")}</p>`;
  html += `</div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: ownerItem?.actor ?? null }),
    content: html,
    type: CONST.CHAT_MESSAGE_TYPES.OTHER
  });
}

/** Окно редактирования названия, стоимости и описания */
function editDialog(modifier) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };

    new Dialog({
      title: `Модификатор: ${modifier.name}`,
      content: `<form class="fl-modifier-form">
        <div class="form-group"><label>Название</label><input type="text" name="name" value="${escapeHtml(modifier.name)}" /></div>
        <div class="form-group"><label>Стоимость (п.)</label><input type="number" name="cost" value="${Math.max(0, Math.floor(Number(modifier.cost) || 0))}" min="0" step="1" /></div>
        <div class="form-group"><label>Описание</label><textarea name="description" rows="8">${escapeHtml(modifier.description)}</textarea></div>
      </form>`,
      buttons: {
        save: {
          icon: '<i class="fas fa-save"></i>',
          label: "Сохранить",
          callback: (html) => finish({
            name: String(html.find('[name="name"]').val() ?? "").trim() || "Модификатор",
            cost: Math.max(0, Math.floor(Number(html.find('[name="cost"]').val()) || 0)),
            description: String(html.find('[name="description"]').val() ?? "")
          })
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => finish(null) }
      },
      default: "save",
      close: () => finish(null)
    }, { width: 480, classes: ["dialog", "fixers-losers", "modifier-dialog"] }).render(true);
  });
}

async function confirmDelete(name) {
  return Dialog.confirm({
    title: "Удалить модификатор",
    content: `<p>Удалить модификатор «${escapeHtml(name)}»?</p>`,
    defaultYes: false,
    options: { classes: ["dialog", "fixers-losers"] }
  });
}

/** Добавить модификаторы в ключевое снаряжение */
export async function addModifiersToItem(item, modifiers) {
  if (!acceptsModifiers(item)) {
    ui.notifications.warn("Модификаторы можно добавлять только в ключевое снаряжение.");
    return false;
  }
  const list = foundry.utils.deepClone(item.system?.modifiers ?? []);
  list.push(...modifiers);
  await item.update({ "system.modifiers": list });
  return true;
}

/**
 * Обработчики карточек модификаторов.
 * @param {Application} sheet
 * @param {jQuery} html
 * @param {(ownerId: string) => Item|null} resolveOwner
 */
export function activateModifierListeners(sheet, html, resolveOwner) {
  const expanded = (sheet._expandedModifiers ??= new Set());

  const ownerOf = (element) => {
    const id = element.closest(".fl-modifiers")?.dataset.ownerItem;
    return id ? resolveOwner(id) : null;
  };
  const indexOf = (element) => Number(element.closest(".fl-modifier")?.dataset.index);

  const fit = (card) => {
    const area = card.querySelector("textarea");
    if (!area) return;
    if (card.classList.contains("open")) {
      area.style.height = "auto";
      area.style.height = `${area.scrollHeight}px`;
    } else {
      area.style.height = "";
    }
  };
  html.find(".fl-modifier.open").each((_, card) => fit(card));

  html.find(".fl-modifier-toggle").on("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const card = event.currentTarget.closest(".fl-modifier");
    const key = `${event.currentTarget.closest(".fl-modifiers")?.dataset.ownerItem}:${indexOf(event.currentTarget)}`;
    const open = card.classList.toggle("open");
    if (open) expanded.add(key); else expanded.delete(key);
    fit(card);
  });

  // Клики внутри блока не должны сворачивать карточку предмета
  html.find(".fl-modifiers").on("click", (event) => event.stopPropagation());

  html.find(".fl-modifier-text").on("change", async (event) => {
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.modifiers ?? []);
    if (!list[index]) return;
    list[index].description = event.currentTarget.value;
    await owner.update({ "system.modifiers": list });
  });

  html.find(".fl-modifier-chat").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const modifier = owner?.system?.modifiers?.[indexOf(event.currentTarget)];
    if (modifier) await postModifierToChat(modifier, owner);
  });

  html.find(".fl-modifier-edit").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.modifiers ?? []);
    if (!list[index]) return;
    const result = await editDialog(list[index]);
    if (!result) return;
    list[index] = { ...list[index], ...result };
    await owner.update({ "system.modifiers": list });
  });

  html.find(".fl-modifier-delete").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.modifiers ?? []);
    if (!list[index]) return;
    if (!(await confirmDelete(list[index].name))) return;
    list.splice(index, 1);
    await owner.update({ "system.modifiers": list });
  });

  html.find(".fl-modifier-add").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    if (!owner?.isOwner) return;
    if (!acceptsModifiers(owner)) {
      ui.notifications.warn("Модификаторы доступны только для ключевого снаряжения.");
      return;
    }
    const result = await editDialog(newModifier());
    if (!result) return;
    await addModifiersToItem(owner, [newModifier(result)]);
  });

  html.find(".fl-modifiers").on("dragover", (event) => {
    event.preventDefault();
    event.currentTarget.classList.add("drag-over");
  }).on("dragleave drop", (event) => {
    event.currentTarget.classList.remove("drag-over");
  });
}

/**
 * Обработка перетаскивания предмета-модификатора на лист.
 * @returns {Promise<boolean>} true, если это был модификатор и он обработан здесь
 */
export async function handleModifierDrop(sheet, event, data, resolveOwner, defaultOwner = null) {
  if (data?.type !== "Item") return false;

  let dropped = null;
  try {
    dropped = await Item.implementation.fromDropData(data);
  } catch (error) {
    return false;
  }
  if (dropped?.type !== "modifier") return false;

  const target = event?.target?.closest?.(".fl-modifiers, .item[data-item-id]");
  const targetId = target?.dataset?.ownerItem ?? target?.dataset?.itemId ?? null;
  const owner = defaultOwner ?? (targetId ? resolveOwner(targetId) : null);

  if (!owner) {
    ui.notifications.info("Перетащите модификатор на карточку ключевого снаряжения.");
    return true;
  }
  if (!owner.isOwner) return true;

  if (await addModifiersToItem(owner, [modifierFromItem(dropped)])) {
    ui.notifications.info(`Модификатор «${dropped.name}» добавлен: ${owner.name}`);
  }
  return true;
}

export { getDragData };
