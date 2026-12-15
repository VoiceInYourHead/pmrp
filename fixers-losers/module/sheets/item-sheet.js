/**
 * Универсальный лист предмета для Fixers-Losers
 */
import {
  buildTriggerViews, acceptsTriggers, activateTriggerListeners, handleTriggerDrop, getDragData
} from "./triggers.js";
import {
  buildModifierViews, acceptsModifiers, activateModifierListeners, handleModifierDrop, modifiersTotalCost
} from "./modifiers.js";
import { buildTraitViews, activateRaceListeners } from "./races.js";

export class FixersLosersItemSheet extends ItemSheet {

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "sheet", "item"],
      width: 520,
      height: 600,
      tabs: [{ navSelector: ".sheet-tabs", contentSelector: ".sheet-body", initial: "description" }]
    });
  }

  /** @override */
  get template() {
    const path = "systems/fixers-losers/templates/item";
    return `${path}/${this.item.type}-sheet.html`;
  }

  /** @override */
  getData() {
    const context = super.getData();
    const itemData = this.item.toObject(false);

    context.system = itemData.system;
    context.flags = itemData.flags;
    context.config = CONFIG.FIXERSLOSERS;

    // Дополнительные данные для разных типов
    if (this.item.type === 'attack') {
      context.calculatedCost = itemData.system.calculatedCost;
    }

    // Ключевое снаряжение: модификаторы (карточки с редактируемым описанием)
    if (this.item.type === 'equipment') {
      context.totalCost = modifiersTotalCost(itemData.system.modifiers);
      context.modifierViews = buildModifierViews(this.item, this._expandedModifiers ?? new Set());
      context.modifierOwnerId = this.item.id;
      context.modifierAllowAdd = acceptsModifiers(this.item);
    }

    // Вид: список особенностей
    if (this.item.type === 'race') {
      context.traitViews = buildTraitViews(this.item, this._expandedRace ?? new Set());
      context.traitOwnerId = this.item.id;
    }

    // Атаки: триггеры (карточки с редактируемыми условием и эффектом)
    if (this.item.type === 'attack') {
      context.triggerViews = buildTriggerViews(this.item, this._expandedTriggerFields ?? new Set());
      context.triggerOwnerId = this.item.id;
      context.triggerAllowAdd = acceptsTriggers(this.item);
    }

    return context;
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    if (!this.isEditable) return;

    // Триггеры атак и модификаторы ключевого снаряжения
    const resolveSelf = (id) => (id === this.item.id ? this.item : null);
    activateTriggerListeners(this, html, resolveSelf);
    activateModifierListeners(this, html, resolveSelf);
    activateRaceListeners(this, html, resolveSelf);

    // Перетаскивание триггера (в атаку) или модификатора (в ключевое снаряжение) из компендиума или мира
    html.on("dragover", (event) => event.preventDefault());
    html.on("drop", async (event) => {
      const data = getDragData(event);
      const handled = this.item.type === 'attack'
        ? await handleTriggerDrop(this, event, data, () => this.item, this.item)
        : (this.item.type === 'equipment' ? await handleModifierDrop(this, event, data, () => this.item, this.item) : false);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    });

    // Монеты атаки
    html.find('.coin-control').click(this._onCoinControl.bind(this));

    // Редактирование полей
    html.find('.inline-edit').change(this._onInlineEdit.bind(this));
  }

  /**
   * Управление монетами атаки
   */
  async _onCoinControl(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const color = button.dataset.color;
    const action = button.dataset.action;

    const coins = this.item.system.coins || {};
    const current = coins[color] || 0;

    if (action === 'increase') {
      coins[color] = current + 1;
    } else if (action === 'decrease') {
      coins[color] = Math.max(0, current - 1);
    }

    await this.item.update({ "system.coins": coins });
  }

  /**
   * Редактирование встроенных полей
   */
  async _onInlineEdit(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const field = element.dataset.field;
    let value = element.value;

    // Преобразуем типы
    if (element.type === 'number') {
      value = parseInt(value) || 0;
    } else if (element.type === 'checkbox') {
      value = element.checked;
    }

    await this.item.update({ [field]: value });
  }
}
