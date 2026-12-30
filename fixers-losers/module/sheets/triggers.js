/**
 * Триггеры: общая логика карточек, создания, редактирования, вывода в чат и перетаскивания.
 *
 * Триггер как предмет (Item типа "trigger") хранится в компендиуме или в мире. Когда его
 * добавляют в атаку, в `system.triggers` этой атаки кладётся копия
 * ({ name, cost, condition, effect, sourceUuid }). Так триггер остаётся рабочим, даже если оригинал
 * в компендиуме потом изменят или удалят.
 *
 * Триггеры есть у атак, противодействий и снаряжения. Один и тот же код обслуживает листы персонажа и НПС
 * (карточки атак и снаряжения) и листы предметов.
 */

/** После скольких символов (или при переносе строки) поле условия/эффекта сворачивается */
const LONG_TEXT_LENGTH = 70;

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Данные перетаскивания (в Foundry 13 TextEditor переехал в foundry.applications.ux) */
export function getDragData(event) {
  const editor = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
  return editor.getDragEventData(event.originalEvent ?? event);
}

/** Пустой триггер со значениями по умолчанию */
export function newTrigger(data = {}) {
  return { name: "Новый триггер", cost: 1, condition: "", effect: "", sourceUuid: "", ...data };
}

/** Копия триггера-предмета для вложения в снаряжение или атаку */
export function triggerFromItem(item) {
  return newTrigger({
    name: item.name,
    cost: Math.max(0, Math.floor(Number(item.system?.cost) || 0)),
    condition: item.system?.condition ?? "",
    effect: item.system?.effect ?? "",
    sourceUuid: item.uuid ?? ""
  });
}

const isLong = (text) => String(text ?? "").length > LONG_TEXT_LENGTH || String(text ?? "").includes("\n");

/**
 * Данные карточек триггеров для шаблона.
 * @param {object} item  Предмет (документ или его данные): снаряжение или атака
 * @param {Set<string>} [expanded]  Какие поля сейчас раскрыты (ключи вида "<id>:<индекс>:<поле>")
 */
export function buildTriggerViews(item, expanded = new Set()) {
  const ownerId = item?._id ?? item?.id ?? "";
  const triggers = item?.system?.triggers ?? [];
  return triggers.map((trigger, index) => {
    const cost = Math.max(0, Math.floor(Number(trigger.cost) || 0));
    return {
      index,
      ownerId,
      name: trigger.name || "Триггер",
      cost,
      condition: trigger.condition ?? "",
      effect: trigger.effect ?? "",
      conditionLong: isLong(trigger.condition),
      effectLong: isLong(trigger.effect),
      conditionOpen: expanded.has(`${ownerId}:${index}:condition`),
      effectOpen: expanded.has(`${ownerId}:${index}:effect`),
      fromCompendium: !!trigger.sourceUuid
    };
  });
}

/** Сообщение в чат с одним триггером */
export async function postTriggerToChat(trigger, ownerItem) {
  const cost = Math.max(0, Math.floor(Number(trigger.cost) || 0));
  let html = `<div class="fixers-losers-chat trigger-card">`;
  html += `<h3>${escapeHtml(trigger.name)} <span class="trigger-cost">(${cost} п.)</span></h3>`;
  if (ownerItem?.name) html += `<p class="trigger-owner"><strong>${ownerLabel(ownerItem)}:</strong> ${escapeHtml(ownerItem.name)}</p>`;
  if (trigger.condition) html += `<p><strong>Условие:</strong> ${escapeHtml(trigger.condition)}</p>`;
  if (trigger.effect) html += `<p><strong>Эффект:</strong> ${escapeHtml(trigger.effect)}</p>`;
  html += `</div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: ownerItem?.actor ?? null }),
    content: html,
    type: CONST.CHAT_MESSAGE_TYPES.OTHER
  });
}

/** Окно редактирования названия, стоимости и текстов триггера */
export function editDialog(trigger, position = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };

    new Dialog({
      title: `Триггер: ${trigger.name}`,
      content: `<form class="fl-trigger-form">
        <div class="form-group"><label>Название</label><input type="text" name="name" value="${escapeHtml(trigger.name)}" /></div>
        <div class="form-group"><label>Стоимость (п.)</label><input type="number" name="cost" value="${Math.max(0, Math.floor(Number(trigger.cost) || 0))}" min="0" step="1" /></div>
        <div class="form-group"><label>Условие</label><textarea name="condition" rows="3">${escapeHtml(trigger.condition)}</textarea></div>
        <div class="form-group"><label>Эффект</label><textarea name="effect" rows="4">${escapeHtml(trigger.effect)}</textarea></div>
      </form>`,
      buttons: {
        save: {
          icon: '<i class="fas fa-save"></i>',
          label: "Сохранить",
          callback: (html) => finish({
            name: String(html.find('[name="name"]').val() ?? "").trim() || "Триггер",
            cost: Math.max(0, Math.floor(Number(html.find('[name="cost"]').val()) || 0)),
            condition: String(html.find('[name="condition"]').val() ?? ""),
            effect: String(html.find('[name="effect"]').val() ?? "")
          })
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => finish(null) }
      },
      default: "save",
      close: () => finish(null)
    }, { width: 480, classes: ["dialog", "fixers-losers", "trigger-dialog"], ...position }).render(true);
  });
}

/** Подтверждение удаления */
export async function confirmDelete(name, position = {}) {
  return Dialog.confirm({
    title: "Удалить триггер",
    content: `<p>Удалить триггер «${escapeHtml(name)}»?</p>`,
    defaultYes: false,
    options: { classes: ["dialog", "fixers-losers"], ...position }
  });
}

/** Триггеры хранят атаки, противодействия и снаряжение */
export function acceptsTriggers(item) {
  return !!item && ["attack", "counter", "equipment"].includes(item.type);
}

/** Подпись владельца триггера в чате */
function ownerLabel(item) {
  if (item?.type === "counter") return "Противодействие";
  if (item?.type === "equipment") return "Предмет";
  return "Атака";
}

/** Добавить триггеры в предмет */
export async function addTriggersToItem(item, triggers) {
  if (!acceptsTriggers(item)) {
    ui.notifications.warn("Триггеры можно добавлять только в атаки, противодействия и снаряжение.");
    return false;
  }
  const list = foundry.utils.deepClone(item.system?.triggers ?? []);
  list.push(...triggers);
  await item.update({ "system.triggers": list });
  return true;
}

/**
 * Обработчики карточек триггеров.
 * @param {Application} sheet  Лист (персонажа, НПС или предмета)
 * @param {jQuery} html
 * @param {(ownerId: string) => Item|null} resolveOwner  Как найти предмет-владельца по id из data-owner-item
 */
export function activateTriggerListeners(sheet, html, resolveOwner) {
  const expanded = (sheet._expandedTriggerFields ??= new Set());

  const ownerOf = (element) => {
    const id = element.closest("[data-owner-item]")?.dataset.ownerItem;
    return id ? resolveOwner(id) : null;
  };
  const indexOf = (element) => Number(element.closest(".fl-trigger")?.dataset.index);

  // Сворачивание/разворачивание длинных условий и эффектов
  const fit = (field) => {
    const area = field.querySelector("textarea");
    if (!area) return;
    if (field.classList.contains("open")) {
      area.style.height = "auto";
      area.style.height = `${area.scrollHeight}px`;
    } else {
      area.style.height = "";
    }
  };
  html.find(".fl-trigger-field.open").each((_, field) => fit(field));

  html.find(".fl-trigger-toggle").on("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const field = event.currentTarget.closest(".fl-trigger-field");
    const key = `${event.currentTarget.closest("[data-owner-item]")?.dataset.ownerItem}:${indexOf(event.currentTarget)}:${field.dataset.field}`;
    const open = field.classList.toggle("open");
    if (open) expanded.add(key); else expanded.delete(key);
    fit(field);
  });

  // Клики внутри блока триггеров не должны сворачивать карточку атаки/предмета
  html.find(".fl-triggers").on("click", (event) => event.stopPropagation());

  // Правка условия/эффекта прямо в карточке
  html.find(".fl-trigger-text").on("change", async (event) => {
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    const field = event.currentTarget.dataset.field;
    if (!owner || !owner.isOwner || !["condition", "effect"].includes(field)) return;
    const list = foundry.utils.deepClone(owner.system?.triggers ?? []);
    if (!list[index]) return;
    list[index][field] = event.currentTarget.value;
    await owner.update({ "system.triggers": list });
  });

  html.find(".fl-trigger-chat").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const trigger = owner?.system?.triggers?.[indexOf(event.currentTarget)];
    if (trigger) await postTriggerToChat(trigger, owner);
  });

  html.find(".fl-trigger-edit").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.triggers ?? []);
    if (!list[index]) return;
    const result = await editDialog(list[index]);
    if (!result) return;
    list[index] = { ...list[index], ...result };
    await owner.update({ "system.triggers": list });
  });

  html.find(".fl-trigger-delete").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = indexOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.triggers ?? []);
    if (!list[index]) return;
    if (!(await confirmDelete(list[index].name))) return;
    list.splice(index, 1);
    await owner.update({ "system.triggers": list });
  });

  // Ручное создание: сразу открываем окно с полями
  html.find(".fl-trigger-add").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    if (!owner?.isOwner) return;
    if (!acceptsTriggers(owner)) {
      ui.notifications.warn("Триггеры доступны только для атак, противодействий и снаряжения.");
      return;
    }
    const result = await editDialog(newTrigger());
    if (!result) return;
    await addTriggersToItem(owner, [newTrigger(result)]);
  });

  // Перетаскивание триггера из компендиума или мира прямо на блок триггеров
  html.find(".fl-triggers").on("dragover", (event) => {
    event.preventDefault();
    event.currentTarget.classList.add("drag-over");
  }).on("dragleave drop", (event) => {
    event.currentTarget.classList.remove("drag-over");
  });
}

/**
 * Обработка перетаскивания предмета-триггера на лист.
 * @param {Application} sheet
 * @param {DragEvent} event
 * @param {object} data   Данные перетаскивания
 * @param {(ownerId: string) => Item|null} resolveOwner
 * @param {Item|null} [defaultOwner]  Владелец по умолчанию (для листа предмета)
 * @returns {Promise<boolean>} true, если перетаскивание было триггером и обработано здесь
 */
export async function handleTriggerDrop(sheet, event, data, resolveOwner, defaultOwner = null) {
  if (data?.type !== "Item") return false;

  let dropped = null;
  try {
    dropped = await Item.implementation.fromDropData(data);
  } catch (error) {
    return false;
  }
  if (dropped?.type !== "trigger") return false;

  // Куда именно бросили: на блок триггеров, на карточку снаряжения или атаки
  const target = event?.target?.closest?.("[data-owner-item], .item[data-item-id], .fl-attack[data-item-id]");
  const targetId = target?.dataset?.ownerItem ?? target?.dataset?.itemId ?? null;
  const owner = defaultOwner ?? (targetId ? resolveOwner(targetId) : null);

  if (!owner) {
    ui.notifications.info("Перетащите триггер на карточку атаки, противодействия или снаряжения.");
    return true;
  }
  if (!owner.isOwner) return true;

  if (await addTriggersToItem(owner, [triggerFromItem(dropped)])) {
    ui.notifications.info(`Триггер «${dropped.name}» добавлен: ${owner.name}`);
  }
  return true;
}
