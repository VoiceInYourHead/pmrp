/**
 * Универсальный лист предмета для Fixers-Losers
 */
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

    if (this.item.type === 'equipment') {
      context.totalCost = itemData.system.totalCost || 0;
      context.triggers = itemData.system.triggers || [];
    }

    return context;
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    if (!this.isEditable) return;

    // Триггеры снаряжения
    html.find('.trigger-create').click(this._onTriggerCreate.bind(this));
    html.find('.trigger-delete').click(this._onTriggerDelete.bind(this));
    html.find('.trigger-edit').click(this._onTriggerEdit.bind(this));

    // Монеты атаки
    html.find('.coin-control').click(this._onCoinControl.bind(this));

    // Редактирование полей
    html.find('.inline-edit').change(this._onInlineEdit.bind(this));
  }

  /**
   * Создать новый триггер
   */
  async _onTriggerCreate(event) {
    event.preventDefault();

    const triggers = this.item.system.triggers || [];
    triggers.push({
      name: "Новый триггер",
      condition: "",
      effect: "",
      cost: 1
    });

    await this.item.update({ "system.triggers": triggers });
  }

  /**
   * Удалить триггер
   */
  async _onTriggerDelete(event) {
    event.preventDefault();
    const index = parseInt(event.currentTarget.dataset.index);

    const triggers = this.item.system.triggers || [];
    triggers.splice(index, 1);

    await this.item.update({ "system.triggers": triggers });
  }

  /**
   * Редактировать триггер
   */
  async _onTriggerEdit(event) {
    event.preventDefault();
    const index = parseInt(event.currentTarget.dataset.index);
    const triggers = this.item.system.triggers || [];
    const trigger = triggers[index];

    if (!trigger) return;

    // Открываем диалог редактирования триггера
    new Dialog({
      title: `Редактировать триггер: ${trigger.name}`,
      content: `
        <form>
          <div class="form-group">
            <label>Название:</label>
            <input type="text" name="name" value="${trigger.name}" />
          </div>
          <div class="form-group">
            <label>Условие активации:</label>
            <textarea name="condition" rows="3">${trigger.condition || ''}</textarea>
          </div>
          <div class="form-group">
            <label>Эффект:</label>
            <textarea name="effect" rows="3">${trigger.effect || ''}</textarea>
          </div>
          <div class="form-group">
            <label>Стоимость (поинты):</label>
            <input type="number" name="cost" value="${trigger.cost || 1}" min="1" />
          </div>
        </form>
      `,
      buttons: {
        save: {
          icon: '<i class="fas fa-save"></i>',
          label: "Сохранить",
          callback: async (html) => {
            trigger.name = html.find('[name="name"]').val();
            trigger.condition = html.find('[name="condition"]').val();
            trigger.effect = html.find('[name="effect"]').val();
            trigger.cost = parseInt(html.find('[name="cost"]').val()) || 1;

            triggers[index] = trigger;
            await this.item.update({ "system.triggers": triggers });
          }
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: "Отмена"
        }
      },
      default: "save"
    }, { width: 500 }).render(true);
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
