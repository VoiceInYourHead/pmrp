import { prepareStatuses, activateStatusListeners } from "./statuses.js";
import { prepareAttacks, activateAttackListeners } from "./attacks.js";
import { buildTriggerViews, activateTriggerListeners, handleTriggerDrop, getDragData } from "./triggers.js";
import { buildModifierViews, acceptsModifiers, activateModifierListeners, handleModifierDrop } from "./modifiers.js";
import { buildCells, prepareHealthView, handleSharedResourceControl, handleSharedCellClick } from "./resources.js";

/**
 * Лист НПС для Fixers-Losers
 */
export class FixersLosersNPCSheet extends ActorSheet {

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "sheet", "actor", "npc"],
      template: "systems/fixers-losers/templates/actor/npc-sheet.html",
      width: 600,
      height: 700,
      tabs: [{ navSelector: ".sheet-tabs", contentSelector: ".sheet-body", initial: "main" }]
    });
  }

  /** @override */
  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;
    context.items = actorData.items;
    context.attacks = actorData.items.filter(i => i.type === 'attack');
    context.equipment = actorData.items.filter(i => i.type === 'equipment');

    // Карточки модификаторов ключевого снаряжения
    for (const item of context.equipment) {
      item.modifierViews = buildModifierViews(item, this._expandedModifiers ?? new Set());
      item.modifierAllowAdd = acceptsModifiers({ type: 'equipment', system: item.system });
    }
    context.config = CONFIG.FIXERSLOSERS;

    // Здоровье: общая полоска, отдельные полоски и травмы (как на листе персонажа)
    prepareHealthView(context);

    // Свет: горизонтальная полоска ячеек
    context.lightCells = buildCells(context.system.light.value, context.system.light.max);

    // Статус-эффекты
    prepareStatuses(this, context);

    // Карточки атак (по концепту)
    prepareAttacks(this, context);

    return context;
  }

  /**
   * Триггеры (в атаки) и модификаторы (в ключевое снаряжение) не создаются как отдельные предметы
   * актёра, а копируются внутрь предмета, на который их бросили. Остальные предметы — как обычно.
   * @override
   */
  async _onDropItem(event, data) {
    const resolve = (id) => this.actor.items.get(id) ?? null;
    if (await handleTriggerDrop(this, event, data, resolve)) return null;
    if (await handleModifierDrop(this, event, data, resolve)) return null;
    return super._onDropItem(event, data);
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    // Раскрытие карточек атак (доступно и в режиме просмотра)
    activateAttackListeners(this, html);

    // Триггеры атак и модификаторы ключевого снаряжения (правка прямо в карточках)
    const resolveItem = (id) => this.actor.items.get(id) ?? null;
    activateTriggerListeners(this, html, resolveItem);
    activateModifierListeners(this, html, resolveItem);

    if (!this.isEditable) return;

    // Блок статус-эффектов
    activateStatusListeners(this, html);

    html.find('.item-chat').click(this._onItemChat.bind(this));
    html.find('.item-header-row').click(this._onItemToggle.bind(this));

    html.find('.resource-control').click(this._onResourceControl.bind(this));
    html.find('.fl-cell, .fl-trauma-cell').click(this._onCellClick.bind(this));
    html.find('.item-use').click(this._onItemUse.bind(this));
    html.find('.item-create').click(this._onItemCreate.bind(this));
    html.find('.item-edit').click(this._onItemEdit.bind(this));
    html.find('.item-delete').click(this._onItemDelete.bind(this));
    html.find('.attack-roll').click(this._onAttackRoll.bind(this));
  }

  async _onResourceControl(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const action = button.dataset.action;
    const resource = button.dataset.resource;
    const amount = parseInt(button.dataset.amount) || 1;

    const actor = this.actor;

    // Здоровье и Свет общие с листом персонажа
    await handleSharedResourceControl(actor, resource, action, amount);
  }

  /**
   * Клик по ячейке Света / секции Травм
   */
  async _onCellClick(event) {
    event.preventDefault();
    const cell = event.currentTarget;
    if (cell.classList.contains('locked')) return;

    const index = Number(cell.dataset.index);
    if (!index) return;

    await handleSharedCellClick(this.actor, cell.dataset.resource, index);
  }

  _onItemUse(event) {
    event.preventDefault();
    const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
    this.actor.items.get(itemId)?.use();
  }

    async _onItemChat(event) {
      event.preventDefault();
      const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
      const item = this.actor.items.get(itemId);
      
      if (item && item.outputToChat) {
        await item.outputToChat();
      }
    }
  
  async _onItemToggle(event) {
    // Если кликнули по кнопкам, не открываем аккордеон
    if ($(event.target).closest('.item-controls').length) return;

    const header = $(event.currentTarget);
    const dropdown = header.siblings('.item-triggers-dropdown');
    const icon = header.find('.toggle-icon');

    dropdown.slideToggle(200);

    if (dropdown.is(':visible')) {
      icon.css('transform', 'rotate(90deg)');
    } else {
      icon.css('transform', 'rotate(0deg)');
    }
  }

  async _onItemCreate(event) {
    event.preventDefault();
    const header = event.currentTarget;
    const type = header.dataset.type;

    const itemData = {
      name: `Новая ${type === 'attack' ? 'атака' : 'способность'}`,
      type: type,
      system: {}
    };

    return await Item.create(itemData, { parent: this.actor });
  }

  _onItemEdit(event) {
    event.preventDefault();
    // Ищем ID либо на самой кнопке, либо у ближайшего родителя с этим атрибутом
    const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
    const item = this.actor.items.get(itemId);
    
    if (item) {
      item.sheet.render(true);
    }
  }

  async _onItemDelete(event) {
    event.preventDefault();
    const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
    const item = this.actor.items.get(itemId);

    if (!item) return;

    const confirmed = await Dialog.confirm({
      title: "Удалить предмет?",
      content: `<p>Удалить <strong>${item.name}</strong>?</p>`,
      yes: () => true,
      no: () => false
    });

    if (confirmed) {
      await item.delete();
      this.render(false); // Перерисовываем лист
    }
  }

  _onAttackRoll(event) {
    event.preventDefault();
    const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
    const item = this.actor.items.get(itemId);

    if (item) {
      item.performAttack();
    }
  }
}