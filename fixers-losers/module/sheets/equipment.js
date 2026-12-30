import { activateItemCards } from "./attacks.js";
import { captureEquipment, animateEquipment } from "./equipment-anim.js";

const PER_PAGE = 9;
// Порядок совпадает с system.equipment.slots: одежда, оружие ×2, спец ×4
const POS = [[36.6, 35.2], [0, 9.8], [73.2, 9.3], [37, 0], [0, 52.6], [73.2, 52.6], [36.4, 69.8]];
const DEFAULTS = [["Одежда", "armor"], ["Оружие 1", "weapon"], ["Оружие 2", "weapon"], ["Спец-предмет 1", "special"],
  ["Спец-предмет 2", "special"], ["Спец-предмет 3", "special"], ["Спец-предмет 4", "special"]];
const SLOT_LABELS = { armor: "Одежда", weapon: "Оружие", special: "Спец-предмет", custom: "Пользовательский" };

function getSlots(actor) {
  const saved = Object.values(actor.system.equipment?.slots ?? {});
  return DEFAULTS.map(([name, type], i) => ({ name, type, itemId: "", ...saved[i] }));
}

export function buildEquipmentView(sheet) {
  captureEquipment(sheet);
  const actor = sheet.actor;
  const used = new Set();
  const slots = getSlots(actor).map((s, i) => {
    const item = s.itemId && !used.has(s.itemId) ? actor.items.get(s.itemId) : null;
    if (item) used.add(item.id);
    return { index: i, name: s.name, x: POS[i][0], y: POS[i][1], item: item && { id: item.id, name: item.name, img: item.img } };
  });
  const free = actor.items.filter(i => i.type === "equipment" && !used.has(i.id)).sort((a, b) => a.sort - b.sort);
  const pages = Math.max(1, Math.ceil(free.length / PER_PAGE));
  const page = (sheet._vmPage ?? 0) % pages;
  sheet._vmPage = page;
  const shown = free.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map(i => ({ id: i.id, name: i.name, img: i.img }));
  const shelves = [0, 1, 2].map(r => ({ top: 24 + r * 25, items: shown.slice(r * 3, r * 3 + 3) }));
  return { slots, shelves, page: page + 1, pages };
}

/** Положить предмет в слот (target = null — вернуть в автомат). */
async function moveItem(actor, item, target) {
  const slots = getSlots(actor);
  const from = slots.findIndex(s => s.itemId === item.id);
  if (target !== null) {
    const slot = slots[target];
    const type = item.system.slotType;
    if (item.system.equipmentType === "reactive" && type !== "custom" && type !== slot.type) {
      return ui.notifications.warn(`«${item.name}» нельзя положить в слот «${slot.name}».`);
    }
    // Если слот занят, прежний предмет уходит на освободившееся место (или в автомат)
    if (from >= 0) slots[from].itemId = slot.itemId;
    slot.itemId = item.id;
  } else if (from >= 0) slots[from].itemId = "";
  return actor.update({ "system.equipment.slots": slots });
}

/** Перетаскивание на вкладке снаряжения. Возвращает true, если обработано. */
export async function handleEquipmentDrop(sheet, event, data, fallback) {
  const slotEl = event.target.closest?.(".fl-doll-slot");
  const inMachine = event.target.closest?.(".fl-vm");
  if (!sheet.isEditable || (!slotEl && !inMachine)) return false;
  let item = await Item.implementation.fromDropData(data);
  if (item?.type !== "equipment") return false;
  const own = item.parent?.uuid === sheet.actor.uuid;
  // Отсюда значок «долетит» до своего места
  sheet._vmDrop = { id: own ? item.id : null, x: event.clientX, y: event.clientY, time: Date.now() };
  if (!own) {
    const created = await fallback();
    item = Array.isArray(created) ? created[0] : created;
  }
  if (item) await moveItem(sheet.actor, item, slotEl ? Number(slotEl.dataset.slot) : null);
  return true;
}

export function activateEquipmentListeners(sheet, html) {
  activateItemCards(sheet, html.find(".fl-inv-item"));
  animateEquipment(sheet, html);
  // Пока предмет тащат, подсвечиваются места, куда его можно положить
  const zones = html.find(".fl-doll-slot, .fl-vm");
  html.find(".fl-inv-item")
    .on("dragstart", (event) => {
      event.currentTarget.classList.add("fl-dragging");
      zones.addClass("fl-drop-zone");
    })
    .on("dragend", (event) => {
      event.currentTarget.classList.remove("fl-dragging");
      zones.removeClass("fl-drop-zone fl-drop-over");
    });
  zones
    .on("dragover", (event) => event.currentTarget.classList.add("fl-drop-over"))
    .on("dragleave drop", (event) => {
      if (event.type === "drop" || !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.classList.remove("fl-drop-over");
    });
  html.find(".fl-vm-next").on("click", (event) => {
    event.stopPropagation();
    sheet._vmPage = (sheet._vmPage ?? 0) + 1;
    sheet._vmFlip = true;
    sheet.render(false);
  });
  if (!sheet.isEditable) return;
  html.find(".fl-vm").on("click", async () => {
    const yes = await Dialog.confirm({ title: "Новый предмет", content: "<p>Создать новый предмет снаряжения?</p>", defaultYes: false });
    if (!yes) return;
    const [item] = await sheet.actor.createEmbeddedDocuments("Item", [{ name: "Новый предмет", type: "equipment" }]);
    item?.sheet.render(true);
  });
}

/** Карточка предмета, всплывающая на листе (показывает и закрепляет её attacks.js) */
export function equipmentCardHtml(item, triggersHtml, editable) {
  const esc = (value) => foundry.utils.escapeHTML(String(value ?? ""));
  const sys = item.system;
  const reactive = sys.equipmentType === "reactive";
  const triggers = Object.values(sys.triggers ?? {});
  const cost = triggers.reduce((sum, t) => sum + (Number(t.cost) || 0), 0) || Number(sys.cost) || 0;
  const slot = reactive ? (SLOT_LABELS[sys.slotType] ?? sys.slotType ?? "Не указан") : "Любой слот";
  const description = String(sys.description ?? "").trim();
  return `
    <div class="fl-gear-head">
      <div class="fl-gear-icon">
        <img src="${esc(item.img)}" alt="">
        <b title="Стоимость в поинтах">${cost}</b>
      </div>
      <div class="fl-gear-titles">
        <div class="fl-gear-name"><span>${esc(item.name)}</span></div>
        <div class="fl-gear-meta"><b>${reactive ? "Ключевое" : "Мгновенное"}</b><span>${esc(slot)}</span></div>
      </div>
    </div>
    <div class="fl-atkcard-triggers">
      ${description ? `<p class="fl-tip-desc">${esc(description).replace(/\n/g, "<br>")}</p>` : ""}
      ${triggersHtml}
      <div class="fl-tip-footer">
        ${editable && !reactive ? `<button type="button" data-use-item><i class="fas fa-hand-sparkles"></i> Использовать</button>` : ""}
        <button type="button" data-chat-item><i class="fas fa-comment-alt"></i> В чат</button>
        <button type="button" class="fl-tip-edit" data-add-trigger><i class="fas fa-plus"></i> Триггер</button>
        <button type="button" class="fl-tip-edit danger" data-delete-item><i class="fas fa-trash"></i> Удалить</button>
      </div>
      <p class="fl-tip-hint">Двойной клик по предмету — редактирование</p>
    </div>`;
}
