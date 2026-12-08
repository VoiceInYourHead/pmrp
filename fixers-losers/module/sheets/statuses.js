/**
 * Статус-эффекты на листах персонажа и НПС.
 *
 * Статус-эффект — полноценный предмет типа "status" (как атака или снаряжение):
 *   item.name            — название
 *   item.img             — иконка
 *   item.system.count    — количество
 *   item.system.description — описание
 * Его можно создать в разделе «Предметы», сохранить в компендиум «Статус-эффекты»
 * и добавлять на лист (персонажа или НПС) простым перетаскиванием.
 *
 * Модуль общий для обоих листов: prepareStatuses() вызывается из getData(),
 * activateStatusListeners() — из activateListeners().
 */

/** Иконка нового статуса по умолчанию (её можно сменить кликом по иконке) */
export const DEFAULT_STATUS_ICON = "systems/fixers-losers/assets/ui_icons/CoinNegativeIcon.png";

/** Картинка по умолчанию, которую Foundry ставит новым предметам */
const FOUNDRY_DEFAULT_ITEM_IMG = "icons/svg/item-bag.svg";

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[character]));
}

/** Иконка статуса (у предмета без своей картинки — иконка по умолчанию) */
export function statusIcon(item) {
  return item.img && item.img !== FOUNDRY_DEFAULT_ITEM_IMG ? item.img : DEFAULT_STATUS_ICON;
}

/** Все статус-эффекты актёра в порядке сортировки листа */
export function getStatusItems(actor) {
  return actor.items
    .filter((item) => item.type === "status")
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
}

function getStatusItem(actor, element) {
  const id = $(element).closest(".status-item").attr("data-status-id");
  return actor.items.get(id);
}

/**
 * Добавить данные статусов в контекст листа.
 * Развёрнутые панели запоминаются на листе, чтобы они не схлопывались при обновлении.
 */
export function prepareStatuses(sheet, context) {
  const expanded = (sheet._expandedStatuses ??= new Set());
  context.statuses = getStatusItems(sheet.actor).map((item) => ({
    id: item.id,
    name: item.name,
    icon: statusIcon(item),
    count: Number(item.system.count) || 0,
    description: item.system.description ?? "",
    expanded: expanded.has(item.id)
  }));
}

/**
 * Навесить обработчики блока статусов.
 */
export function activateStatusListeners(sheet, html) {
  const actor = sheet.actor;
  const expanded = (sheet._expandedStatuses ??= new Set());

  // Добавить новый (пустой) статус. Готовые пресеты добавляются перетаскиванием из компендиума.
  html.find(".status-add").click(async (event) => {
    event.preventDefault();

    const id = foundry.utils.randomID(16);

    // Сразу раскрываем панель, чтобы можно было вписать описание
    expanded.add(id);

    await actor.createEmbeddedDocuments("Item", [{
      _id: id,
      name: "Новый статус",
      type: "status",
      img: DEFAULT_STATUS_ICON,
      system: { count: 0, description: "" }
    }], { keepId: true });
  });

  // Развернуть / свернуть панель описания по клику на строку статуса
  html.find(".status-header").click((event) => {
    if ($(event.target).closest("input, button, .status-icon").length) return;

    const item = $(event.currentTarget).closest(".status-item");
    const id = item.attr("data-status-id");

    item.find(".status-details").slideToggle(150);
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
  });

  // Изменить количество
  html.find(".status-count-btn").click(async (event) => {
    event.preventDefault();

    const status = getStatusItem(actor, event.currentTarget);
    if (!status) return;

    const delta = Number(event.currentTarget.dataset.delta) || 0;
    await status.update({ "system.count": Math.max(0, (Number(status.system.count) || 0) + delta) });
  });

  // Переименовать
  html.find(".status-name").change(async (event) => {
    const status = getStatusItem(actor, event.currentTarget);
    if (!status) return;

    await status.update({ name: event.currentTarget.value.trim() || "Без названия" });
  });

  // Изменить описание
  html.find(".status-description").change(async (event) => {
    const status = getStatusItem(actor, event.currentTarget);
    if (!status) return;

    await status.update({ "system.description": event.currentTarget.value });
  });

  // Сменить иконку
  html.find(".status-icon").click((event) => {
    event.preventDefault();

    const status = getStatusItem(actor, event.currentTarget);
    if (!status) return;

    const FilePickerClass = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
    new FilePickerClass({
      type: "image",
      current: statusIcon(status),
      callback: async (path) => {
        await status.update({ img: path });
      }
    }).browse();
  });

  // Открыть лист статуса как предмета (для правки и сохранения в компендиум)
  html.find(".status-edit").click((event) => {
    event.preventDefault();
    getStatusItem(actor, event.currentTarget)?.sheet.render(true);
  });

  // Удалить статус
  html.find(".status-delete").click(async (event) => {
    event.preventDefault();

    const status = getStatusItem(actor, event.currentTarget);
    if (!status) return;

    const confirmed = await Dialog.confirm({
      title: "Удалить статус?",
      content: `<p>Удалить статус <strong>${escapeHtml(status.name)}</strong>?</p>`,
      yes: () => true,
      no: () => false
    });
    if (!confirmed) return;

    expanded.delete(status.id);
    await status.delete();
  });

  // Вывести всю информацию о статусе в чат (название, количество, описание)
  html.find(".status-chat").click(async (event) => {
    event.preventDefault();

    const status = getStatusItem(actor, event.currentTarget);
    if (status) await status.outputToChat();
  });
}
