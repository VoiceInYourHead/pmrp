/**
 * Вид (раса) персонажа: карточка, особенности, вывод в чат, создание и перетаскивание.
 *
 * Вид — предмет (Item типа "race") с описанием и списком особенностей `system.traits`
 * ([{ name, description }]). У персонажа вид хранится как встроенный предмет (не больше одного).
 * Он может быть создан прямо в листе или добавлен перетаскиванием из компендиума «Виды» либо из мира.
 * Один и тот же код обслуживает раздел «Видовое отличие» в листе персонажа и лист самого вида.
 */

import { getDragData } from "./triggers.js";

/** После скольких символов (или строк) описание вида сворачивается */
const LONG_TEXT_LENGTH = 200;
export const RACE_TYPE = "race";

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const withBreaks = (value) => escapeHtml(value).replace(/\n/g, "<br>");
const isLong = (text) => String(text ?? "").length > LONG_TEXT_LENGTH || String(text ?? "").split("\n").length > 3;

/** Вид персонажа (первый встроенный предмет типа race) */
export function findRace(actor) {
  return actor?.items?.find?.((item) => item.type === RACE_TYPE) ?? null;
}

/** Данные особенностей вида для шаблона */
export function buildTraitViews(item, expanded = new Set()) {
  const ownerId = item?._id ?? item?.id ?? "";
  return (item?.system?.traits ?? []).map((trait, index) => ({
    index,
    name: trait?.name || "Особенность",
    description: trait?.description ?? "",
    hasDescription: !!String(trait?.description ?? "").trim(),
    open: expanded.has(`${ownerId}:t${index}`)
  }));
}

/** Данные карточки вида для шаблона (или null, если вида нет) */
export function buildRaceView(item, expanded = new Set()) {
  if (!item) return null;
  const id = item._id ?? item.id;
  const description = item.system?.description ?? "";
  return {
    id,
    name: item.name || "Вид",
    img: item.img || "icons/svg/mystery-man.svg",
    description,
    hasDescription: !!String(description).trim(),
    descriptionLong: isLong(description),
    descriptionOpen: expanded.has(`${id}:desc`),
    traits: buildTraitViews(item, expanded)
  };
}

/** В чат — вся информация о виде: описание и все особенности */
export async function postRaceToChat(item) {
  let html = `<div class="fixers-losers-chat race-card">`;
  html += `<h3>Вид: ${escapeHtml(item.name)}</h3>`;
  if (item.system?.description) html += `<p>${withBreaks(item.system.description)}</p>`;

  const traits = item.system?.traits ?? [];
  if (traits.length) {
    html += `<ul class="race-traits">`;
    for (const trait of traits) {
      html += `<li><strong>${escapeHtml(trait.name)}</strong>`;
      if (trait.description) html += `<div>${withBreaks(trait.description)}</div>`;
      html += `</li>`;
    }
    html += `</ul>`;
  }
  html += `</div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: item.actor ?? null }),
    content: html,
    type: CONST.CHAT_MESSAGE_TYPES.OTHER
  });
}

/** В чат — только одна особенность */
export async function postTraitToChat(trait, item) {
  let html = `<div class="fixers-losers-chat race-card">`;
  html += `<h3>${escapeHtml(trait.name)}</h3>`;
  if (item?.name) html += `<p class="race-owner"><strong>Вид:</strong> ${escapeHtml(item.name)}</p>`;
  if (trait.description) html += `<p>${withBreaks(trait.description)}</p>`;
  html += `</div>`;

  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: item?.actor ?? null }),
    content: html,
    type: CONST.CHAT_MESSAGE_TYPES.OTHER
  });
}

function traitDialog(trait) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };

    new Dialog({
      title: `Особенность: ${trait.name}`,
      content: `<form class="fl-trait-form">
        <div class="form-group"><label>Название</label><input type="text" name="name" value="${escapeHtml(trait.name)}" /></div>
        <div class="form-group"><label>Описание</label><textarea name="description" rows="8">${escapeHtml(trait.description)}</textarea></div>
      </form>`,
      buttons: {
        save: {
          icon: '<i class="fas fa-save"></i>',
          label: "Сохранить",
          callback: (html) => finish({
            name: String(html.find('[name="name"]').val() ?? "").trim() || "Особенность",
            description: String(html.find('[name="description"]').val() ?? "")
          })
        },
        cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена", callback: () => finish(null) }
      },
      default: "save",
      close: () => finish(null)
    }, { width: 460, classes: ["dialog", "fixers-losers", "trait-dialog"] }).render(true);
  });
}

async function confirmDelete(title, name) {
  return Dialog.confirm({
    title,
    content: `<p>Удалить «${escapeHtml(name)}»?</p>`,
    defaultYes: false,
    options: { classes: ["dialog", "fixers-losers"] }
  });
}

/** Создать у персонажа новое (пустое) видовое отличие и открыть его для заполнения */
export async function createRaceOnActor(actor) {
  if (findRace(actor)) {
    ui.notifications.warn("У персонажа уже есть вид. Сначала удалите прежний.");
    return null;
  }
  const [item] = await actor.createEmbeddedDocuments("Item", [{
    name: "Новый вид",
    type: RACE_TYPE,
    system: { description: "", traits: [] }
  }]);
  item?.sheet?.render(true);
  return item ?? null;
}

/**
 * Обработчики карточки вида и списка особенностей.
 * @param {Application} sheet
 * @param {jQuery} html
 * @param {(ownerId: string) => Item|null} resolveOwner
 */
export function activateRaceListeners(sheet, html, resolveOwner) {
  const expanded = (sheet._expandedRace ??= new Set());

  const ownerOf = (element) => {
    const id = element.closest("[data-owner-item]")?.dataset.ownerItem;
    return id ? resolveOwner(id) : null;
  };
  const traitIndex = (element) => Number(element.closest(".fl-trait")?.dataset.index);
  const keyOf = (element, suffix) => `${element.closest("[data-owner-item]")?.dataset.ownerItem}:${suffix}`;

  // Вид можно создать с нуля, если его ещё нет
  html.find(".fl-race-create").on("click", async (event) => {
    event.preventDefault();
    if (sheet.actor?.isOwner) await createRaceOnActor(sheet.actor);
  });

  // Развернуть/свернуть описание вида
  html.find(".fl-race-desc-toggle").on("click", (event) => {
    event.preventDefault();
    const box = event.currentTarget.closest(".fl-race-desc");
    const open = box.classList.toggle("open");
    const key = keyOf(event.currentTarget, "desc");
    if (open) expanded.add(key); else expanded.delete(key);
  });

  // Развернуть/свернуть описание особенности нажатием на её название
  html.find(".fl-trait-name").on("click", (event) => {
    event.preventDefault();
    const row = event.currentTarget.closest(".fl-trait");
    const open = row.classList.toggle("open");
    const key = keyOf(event.currentTarget, `t${traitIndex(event.currentTarget)}`);
    if (open) expanded.add(key); else expanded.delete(key);
  });

  // Вся информация о виде — в чат
  html.find(".fl-race-chat").on("click", async (event) => {
    event.preventDefault();
    const owner = ownerOf(event.currentTarget);
    if (owner) await postRaceToChat(owner);
  });

  // Правка вида (название, картинка, описание) — в листе самого вида
  html.find(".fl-race-edit").on("click", (event) => {
    event.preventDefault();
    ownerOf(event.currentTarget)?.sheet?.render(true);
  });

  // Удалить вид из персонажа
  html.find(".fl-race-remove").on("click", async (event) => {
    event.preventDefault();
    const owner = ownerOf(event.currentTarget);
    if (!owner?.isOwner) return;
    if (await confirmDelete("Удалить вид", owner.name)) await owner.delete();
  });

  // Особенности
  html.find(".fl-trait-chat").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const trait = owner?.system?.traits?.[traitIndex(event.currentTarget)];
    if (trait) await postTraitToChat(trait, owner);
  });

  html.find(".fl-trait-edit").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = traitIndex(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.traits ?? []);
    if (!list[index]) return;
    const result = await traitDialog(list[index]);
    if (!result) return;
    list[index] = { ...list[index], ...result };
    await owner.update({ "system.traits": list });
  });

  html.find(".fl-trait-delete").on("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const owner = ownerOf(event.currentTarget);
    const index = traitIndex(event.currentTarget);
    if (!owner?.isOwner) return;
    const list = foundry.utils.deepClone(owner.system?.traits ?? []);
    if (!list[index]) return;
    if (!(await confirmDelete("Удалить особенность", list[index].name))) return;
    list.splice(index, 1);
    await owner.update({ "system.traits": list });
  });

  html.find(".fl-trait-add").on("click", async (event) => {
    event.preventDefault();
    const owner = ownerOf(event.currentTarget);
    if (!owner?.isOwner) return;
    const result = await traitDialog({ name: "Новая особенность", description: "" });
    if (!result) return;
    const list = foundry.utils.deepClone(owner.system?.traits ?? []);
    list.push(result);
    await owner.update({ "system.traits": list });
  });

  html.find(".fl-race-zone").on("dragover", (event) => {
    event.preventDefault();
    event.currentTarget.classList.add("drag-over");
  }).on("dragleave drop", (event) => {
    event.currentTarget.classList.remove("drag-over");
  });
}

/**
 * Перетаскивание вида (из компендиума или мира) на лист персонажа.
 * Вид копируется встроенным предметом; если вид уже есть, его можно заменить.
 * @returns {Promise<boolean>} true, если это был вид и он обработан здесь
 */
export async function handleRaceDrop(sheet, event, data) {
  if (data?.type !== "Item") return false;

  let dropped = null;
  try {
    dropped = await Item.implementation.fromDropData(data);
  } catch (error) {
    return false;
  }
  if (dropped?.type !== RACE_TYPE) return false;

  const actor = sheet.actor;
  if (!actor?.isOwner) return true;
  // Если бросили вид самого этого персонажа, ничего не делаем
  if (dropped.parent?.id === actor.id) return true;

  const existing = findRace(actor);
  if (existing) {
    const replace = await Dialog.confirm({
      title: "Заменить вид",
      content: `<p>У персонажа уже есть вид «${escapeHtml(existing.name)}». Заменить его на «${escapeHtml(dropped.name)}»?</p>`,
      defaultYes: false,
      options: { classes: ["dialog", "fixers-losers"] }
    });
    if (!replace) return true;
    await existing.delete();
  }

  await actor.createEmbeddedDocuments("Item", [dropped.toObject()]);
  ui.notifications.info(`Вид «${dropped.name}» добавлен.`);
  return true;
}

export { getDragData };
