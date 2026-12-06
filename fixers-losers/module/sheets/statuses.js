/**
 * Статус-эффекты на листах персонажа и НПС.
 *
 * Данные хранятся в actor.system.statuses как массив объектов:
 *   { id, name, icon, count, description }
 *
 * Модуль общий для обоих листов: prepareStatuses() вызывается из getData(),
 * activateStatusListeners() — из activateListeners().
 */

/** Иконка нового статуса по умолчанию (её можно сменить кликом по иконке) */
export const DEFAULT_STATUS_ICON = "systems/fixers-losers/assets/ui_icons/CoinNegativeIcon.png";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[character]));
}

function getStatuses(actor) {
  return foundry.utils.deepClone(actor.system.statuses ?? []);
}

async function saveStatuses(actor, statuses) {
  return actor.update({ "system.statuses": statuses });
}

function getStatusId(element) {
  return $(element).closest(".status-item").attr("data-status-id");
}

/**
 * Добавить данные статусов в контекст листа.
 * Развёрнутые панели запоминаются на листе, чтобы они не схлопывались при обновлении.
 */
export function prepareStatuses(sheet, context) {
  const expanded = (sheet._expandedStatuses ??= new Set());
  context.statuses = (sheet.actor.system.statuses ?? []).map((status) => ({
    ...status,
    expanded: expanded.has(status.id)
  }));
}

/**
 * Навесить обработчики блока статусов.
 */
export function activateStatusListeners(sheet, html) {
  const actor = sheet.actor;
  const expanded = (sheet._expandedStatuses ??= new Set());

  // Добавить статус
  html.find(".status-add").click(async (event) => {
    event.preventDefault();

    const statuses = getStatuses(actor);
    const id = foundry.utils.randomID(16);
    statuses.push({
      id,
      name: "Новый статус",
      icon: DEFAULT_STATUS_ICON,
      count: 0,
      description: ""
    });

    // Сразу раскрываем панель, чтобы можно было вписать описание
    expanded.add(id);
    await saveStatuses(actor, statuses);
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

    const id = getStatusId(event.currentTarget);
    const delta = Number(event.currentTarget.dataset.delta) || 0;

    const statuses = getStatuses(actor);
    const status = statuses.find((s) => s.id === id);
    if (!status) return;

    status.count = Math.max(0, (Number(status.count) || 0) + delta);
    await saveStatuses(actor, statuses);
  });

  // Переименовать
  html.find(".status-name").change(async (event) => {
    const id = getStatusId(event.currentTarget);

    const statuses = getStatuses(actor);
    const status = statuses.find((s) => s.id === id);
    if (!status) return;

    status.name = event.currentTarget.value.trim() || "Без названия";
    await saveStatuses(actor, statuses);
  });

  // Изменить описание
  html.find(".status-description").change(async (event) => {
    const id = getStatusId(event.currentTarget);

    const statuses = getStatuses(actor);
    const status = statuses.find((s) => s.id === id);
    if (!status) return;

    status.description = event.currentTarget.value;
    await saveStatuses(actor, statuses);
  });

  // Сменить иконку
  html.find(".status-icon").click((event) => {
    event.preventDefault();

    const id = getStatusId(event.currentTarget);
    const statuses = getStatuses(actor);
    const status = statuses.find((s) => s.id === id);
    if (!status) return;

    const FilePickerClass = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
    new FilePickerClass({
      type: "image",
      current: status.icon,
      callback: async (path) => {
        const current = getStatuses(actor);
        const target = current.find((s) => s.id === id);
        if (!target) return;

        target.icon = path;
        await saveStatuses(actor, current);
      }
    }).browse();
  });

  // Удалить статус
  html.find(".status-delete").click(async (event) => {
    event.preventDefault();

    const id = getStatusId(event.currentTarget);
    const statuses = getStatuses(actor);
    const status = statuses.find((s) => s.id === id);
    if (!status) return;

    const confirmed = await Dialog.confirm({
      title: "Удалить статус?",
      content: `<p>Удалить статус <strong>${escapeHtml(status.name)}</strong>?</p>`,
      yes: () => true,
      no: () => false
    });
    if (!confirmed) return;

    expanded.delete(id);
    await saveStatuses(actor, statuses.filter((s) => s.id !== id));
  });

  // Вывести всю информацию о статусе в чат (название, количество, описание)
  html.find(".status-chat").click(async (event) => {
    event.preventDefault();

    const id = getStatusId(event.currentTarget);
    const status = (actor.system.statuses ?? []).find((s) => s.id === id);
    if (!status) return;

    const description = escapeHtml(status.description).replace(/\n/g, "<br>");

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: `<div class="fixers-losers-chat status-effect">
        <h3><img class="status-chat-icon" src="${escapeHtml(status.icon)}" alt="" /> ${escapeHtml(status.name)}</h3>
        <p><strong>Количество:</strong> ${Number(status.count) || 0}</p>
        ${description ? `<p>${description}</p>` : `<p><em>Описание не указано.</em></p>`}
      </div>`
    });
  });
}
