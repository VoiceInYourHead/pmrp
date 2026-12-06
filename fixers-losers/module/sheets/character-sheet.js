import { prepareStatuses, activateStatusListeners } from "./statuses.js";

/**
 * Лист персонажа для Fixers-Losers
 */
export class FixersLosersCharacterSheet extends ActorSheet {

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "sheet", "actor", "character"],
      template: "systems/fixers-losers/templates/actor/character-sheet.html",
      width: 720,
      height: 800,
      tabs: [{ navSelector: ".sheet-tabs", contentSelector: ".sheet-body", initial: "main" }],
      dragDrop: [{ dragSelector: ".item-list .item", dropSelector: null }]
    });
  }

  /** @override */
  getData() {
    const context = super.getData();

    // Используем безопасную копию данных актёра
    const actorData = this.actor.toObject(false);
    context.system = actorData.system;
    context.flags = actorData.flags;

    // Подготавливаем данные предметов
    context.items = actorData.items;
    context.attacks = actorData.items.filter(i => i.type === 'attack');
    context.equipment = actorData.items.filter(i => i.type === 'equipment');
    context.species = actorData.items.filter(i => i.type === 'species');
    context.origins = actorData.items.filter(i => i.type === 'origin');
    context.egos = actorData.items.filter(i => i.type === 'ego');
    context.qualities = actorData.items.filter(i => i.type === 'quality');

    // Конфигурация
    context.config = CONFIG.FIXERSLOSERS;

    // Расчёты для отображения
    context.healthPercentage = (context.system.health.value / context.system.health.max) * 100;
    context.sanityPercentage = ((context.system.sanity.value - context.system.sanity.min) /
                                (context.system.sanity.max - context.system.sanity.min)) * 100;

    // Полоски здоровья для визуализации
    context.healthStrips = [];
    for (let i = 0; i < context.system.health.strips; i++) {
      const stripMax = (i + 1) * context.system.health.perStrip;
      const stripMin = i * context.system.health.perStrip;
      const stripCurrent = Math.max(0, Math.min(context.system.health.perStrip,
                                     context.system.health.value - stripMin));

      context.healthStrips.push({
        index: i,
        max: context.system.health.perStrip,
        current: stripCurrent,
        percentage: (stripCurrent / context.system.health.perStrip) * 100,
        empty: stripCurrent === 0
      });
    }

    // Статус-эффекты
    prepareStatuses(this, context);

    return context;
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    // Всё редактируемо по умолчанию
    if (!this.isEditable) return;

    // Блок статус-эффектов
    activateStatusListeners(this, html);

    // Кнопки изменения ресурсов
    html.find('.resource-control').click(this._onResourceControl.bind(this));

    // Раскрытие триггеров снаряжения
    html.find('.item-header-row').click(this._onItemToggle.bind(this));

    html.find('.item-chat').click(this._onItemChat.bind(this));
    
    // Кнопки предметов
    html.find('.item-create').click(this._onItemCreate.bind(this));
    html.find('.item-edit').click(this._onItemEdit.bind(this));
    html.find('.item-delete').click(this._onItemDelete.bind(this));
    html.find('.item-use').click(this._onItemUse.bind(this));

    // Атаки
    html.find('.attack-roll').click(this._onAttackRoll.bind(this));

    // Проверки
    html.find('.make-check').click(this._onMakeCheck.bind(this));

    // Столкновения
    html.find('.start-clash').click(this._onStartClash.bind(this));

    // Отдых
    html.find('.take-rest').click(this._onTakeRest.bind(this));

    // Отвергнуть смерть
    html.find('.reject-death').click(this._onRejectDeath.bind(this));

    // Добавить слот снаряжения
    html.find('.add-equipment-slot').click(this._onAddEquipmentSlot.bind(this));

    // Добавить атаку
    html.find('.add-attack').click(this._onAddAttack.bind(this));

    // Редактирование встроенных полей
    html.find('.inline-edit').change(this._onInlineEdit.bind(this));
  }

  /**
   * Управление ресурсами (кнопки +/-)
   */
  async _onResourceControl(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const action = button.dataset.action;
    const resource = button.dataset.resource;
    const amount = parseInt(button.dataset.amount) || 1;

    const actor = this.actor;
    const system = actor.system;

    switch(resource) {
      case 'health':
        if (action === 'increase') {
          await actor.healDamage(amount);
        } else if (action === 'decrease') {
          await actor.takeDamage(amount);
        }
        break;

      case 'health-strips':
        const currentStrips = system.health.strips || 3;
        const currentPerStrip = system.health.perStrip || 10;
        const newStrips = action === 'increase'
          ? Math.min(10, currentStrips + amount)
          : Math.max(1, currentStrips - amount);
        await actor.update({
          "system.health.strips": newStrips,
          "system.health.max": newStrips * currentPerStrip
        });
        break;

      case 'health-perstrip':
        const strips = system.health.strips || 3;
        const perStrip = system.health.perStrip || 10;
        const newPerStrip = action === 'increase'
          ? Math.min(50, perStrip + amount)
          : Math.max(5, perStrip - amount);
        await actor.update({
          "system.health.perStrip": newPerStrip,
          "system.health.max": strips * newPerStrip
        });
        break;

      case 'light':
        const newLight = action === 'increase'
          ? Math.min(system.light.max, system.light.value + amount)
          : Math.max(0, system.light.value - amount);
        await actor.update({ "system.light.value": newLight });
        break;

      case 'light-max':
        const currentLightMax = system.light.max || 5;
        const newLightMax = action === 'increase'
          ? Math.min(10, currentLightMax + amount)
          : Math.max(1, currentLightMax - amount);
        await actor.update({
          "system.light.max": newLightMax,
          "system.light.value": Math.min(system.light.value, newLightMax)
        });
        break;

      case 'sanity':
        const change = action === 'increase' ? amount : -amount;
        await actor.changeSanity(change);
        break;

      case 'zeal':
        if (action === 'increase') {
          await actor.addZeal(amount);
        } else if (action === 'remove') {
          await actor.removeZeal(amount);
        } else if (action === 'decrease') {
          await actor.spendZeal(amount);
        }
        break;

      case 'zeal-max':
        const currentZealMax = system.zeal.max || 3;
        const newZealMax = action === 'increase'
          ? Math.min(10, currentZealMax + amount)
          : Math.max(1, currentZealMax - amount);
        await actor.update({
          "system.zeal.max": newZealMax,
          "system.zeal.value": Math.min(system.zeal.value, newZealMax)
        });
        break;

      case 'burnout':
        if (action === 'increase') {
          await actor.addBurnout(amount);
        } else if (action === 'decrease') {
          await actor.clearBurnout(amount);
        }
        break;

      case 'burnout-max':
        const currentBurnoutMax = system.burnout.max || 6;
        const newBurnoutMax = action === 'increase'
          ? Math.min(20, currentBurnoutMax + amount)
          : Math.max(1, currentBurnoutMax - amount);
        await actor.update({
          "system.burnout.max": newBurnoutMax,
          "system.burnout.value": Math.min(system.burnout.value, newBurnoutMax)
        });
        break;

      case 'trauma':
        const newTrauma = action === 'increase'
          ? system.health.trauma + amount
          : Math.max(0, system.health.trauma - amount);
        await actor.update({ "system.health.trauma": newTrauma });
        break;
    }
  }

    async _onItemChat(event) {
      event.preventDefault();
      const itemId = event.currentTarget.dataset.itemId || $(event.currentTarget).closest("[data-item-id]").data("itemId");
      const item = this.actor.items.get(itemId);

      if (item && item.outputToChat) {
        await item.outputToChat();
      }
    }
  
  /**
   * Создание нового предмета
   */
  async _onItemCreate(event) {
    event.preventDefault();
    const header = event.currentTarget;
    const type = header.dataset.type;

    const itemData = {
      name: `Новый ${this._getTypeName(type)}`,
      type: type,
      system: {}
    };

    return await Item.create(itemData, { parent: this.actor });
  }

  /**
   * Редактирование предмета
   */
  _onItemEdit(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));
    item.sheet.render(true);
  }

  /**
   * Удаление предмета
   */
  async _onItemDelete(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));

    const confirmed = await Dialog.confirm({
      title: "Удалить предмет?",
      content: `<p>Вы уверены, что хотите удалить <strong>${item.name}</strong>?</p>`,
      yes: () => true,
      no: () => false
    });

    if (confirmed) {
      await item.delete();
      li.slideUp(200, () => this.render(false));
    }
  }

  /**
   * Использование предмета
   */
  _onItemUse(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));

    if (item) {
      item.use();
    }
  }

  /**
   * Бросок атаки
   */
  _onAttackRoll(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));

    if (item) {
      item.performAttack();
    }
  }

  /**
   * Выполнить проверку
   */
  _onMakeCheck(event) {
    event.preventDefault();

    const CoinPoolDialog = game.fixerslosers.CoinPoolDialog;
    new CoinPoolDialog(this.actor, { type: 'check' }).render(true);
  }

  /**
   * Начать столкновение
   */
  _onStartClash(event) {
    event.preventDefault();

    const CoinPoolDialog = game.fixerslosers.CoinPoolDialog;
    new CoinPoolDialog(this.actor, { type: 'clash' }).render(true);
  }

  /**
   * Отдых
   */
  async _onTakeRest(event) {
    event.preventDefault();

    // Первый диалог - условия отдыха
    const conditionsContent = `
      <form>
        <div class="form-group">
          <label><input type="checkbox" name="comfortable"/> Здесь комфортно находиться?</label>
        </div>
        <div class="form-group">
          <label><input type="checkbox" name="safe"/> Здесь достаточно безопасно?</label>
        </div>
        <div class="form-group">
          <label><input type="checkbox" name="canAfford"/> Вы можете позволить себе этот отдых?</label>
        </div>
      </form>
    `;

    new Dialog({
      title: "Отдых - Условия",
      content: conditionsContent,
      buttons: {
        next: {
          icon: '<i class="fas fa-arrow-right"></i>',
          label: "Далее",
          callback: (html) => {
            const comfortable = html.find('[name="comfortable"]').is(':checked');
            const safe = html.find('[name="safe"]').is(':checked');
            const canAfford = html.find('[name="canAfford"]').is(':checked');

            const positiveAnswers = [comfortable, safe, canAfford].filter(x => x).length;

            if (positiveAnswers === 0) {
              ui.notifications.warn("Вы не получаете бонусов от отдыха!");
              this.actor.rest([], false);
              return;
            }

            // Второй диалог - выбор восстановления
            this._showRestChoiceDialog(positiveAnswers, comfortable, safe, canAfford);
          }
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: "Отмена"
        }
      },
      default: "next"
    }).render(true);
  }

  /**
   * Диалог выбора восстановления
   */
  async _showRestChoiceDialog(count, comfortable, safe, canAfford) {
    let choicesHTML = '';
    for (let i = 0; i < count; i++) {
      choicesHTML += `
        <div class="form-group" style="margin-bottom: 15px; padding: 10px; background: #2a2a2a; border-radius: 5px;">
          <label style="display: block; margin-bottom: 5px; color: #e8e8e8;"><strong>Выбор ${i + 1}:</strong></label>
          <select name="choice${i}" style="width: 100%; padding: 5px;">
            <option value="health">💚 Восстановить 5 HP</option>
            <option value="burnout">🔥 Убрать 2 выгорания</option>
            <option value="trauma">💔 Убрать 1 травму (только для протезников)</option>
          </select>
        </div>
      `;
    }

    const choiceContent = `
      <form>
        <p style="margin-bottom: 15px;">Выберите, что восстановить за каждый положительный ответ:</p>
        ${choicesHTML}
      </form>
    `;

    new Dialog({
      title: "Отдых - Выбор восстановления",
      content: choiceContent,
      buttons: {
        rest: {
          icon: '<i class="fas fa-bed"></i>',
          label: "Отдохнуть",
          callback: (html) => {
            const choices = [];
            for (let i = 0; i < count; i++) {
              const choice = html.find(`[name="choice${i}"]`).val();
              choices.push(choice);
            }

            this.actor.rest(choices, comfortable, safe, canAfford);
          }
        },
        cancel: {
          icon: '<i class="fas fa-times"></i>',
          label: "Отмена"
        }
      },
      default: "rest",
      render: (html) => {
        // Добавляем стили для диалога
        html.find('select').css({
          'background': '#1a1a1a',
          'color': '#fff',
          'border': '1px solid #555'
        });
      }
    }).render(true);
  }

  /**
   * Отвергнуть смерть
   */
  async _onRejectDeath(event) {
    event.preventDefault();

    const confirmed = await Dialog.confirm({
      title: "Прикоснуться к свету?",
      content: `<p>Вы прикасаетесь к свету, отвергая смерть.</p>
                <p><strong>Эффекты:</strong></p>
                <ul>
                  <li>Восстановить 1 полоску здоровья</li>
                  <li>Убрать 1 травму</li>
                  <li>Потерять 4 разума</li>
                </ul>
                <p>Продолжить?</p>`,
      yes: () => true,
      no: () => false
    });

    if (confirmed) {
      await this.actor.rejectDeath();
    }
  }

  /**
   * Раскрытие/скрытие списка триггеров предмета
   */
  _onItemToggle(event) {
    // Если кликнули по кнопкам управления (редактировать/удалить), ничего не делаем
    if ($(event.target).closest('.item-controls').length) return;

    const header = $(event.currentTarget);
    // Ищем выпадающий список именно внутри этого li
    const dropdown = header.siblings('.item-triggers-dropdown');
    const icon = header.find('.toggle-icon');

    // Плавно раскрываем/скрываем
    dropdown.slideToggle(200);

    // Вращаем стрелочку: если открыто - вниз (90deg), если закрыто - вправо (0deg)
    if (dropdown.is(':visible')) {
      icon.css('transform', 'rotate(90deg)');
    } else {
      icon.css('transform', 'rotate(0deg)');
    }
  }

  /**
   * Добавить слот снаряжения
   */
  async _onAddEquipmentSlot(event) {
    event.preventDefault();

    const slotName = await this._promptForSlotName();
    if (!slotName) return;

    const system = this.actor.system;
    const customSlots = system.equipment.customSlots || [];

    customSlots.push({
      name: slotName,
      itemId: "",
      type: "custom"
    });

    await this.actor.update({
      "system.equipment.customSlots": customSlots
    });
  }

  /**
   * Добавить атаку
   */
  async _onAddAttack(event) {
    event.preventDefault();

    const itemData = {
      name: "Новая атака",
      type: "attack",
      system: {
        light: 1,
        coins: {
          green: 1,
          red: 0,
          orange: 0,
          black: 0
        },
        damage: 5,
        damageType: "slash"
      }
    };

    await Item.create(itemData, { parent: this.actor });
  }

  /**
   * Редактирование встроенных полей
   */
  async _onInlineEdit(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const field = element.dataset.field;
    const value = element.value;

    await this.actor.update({ [field]: value });
  }

  /**
   * Запрос имени для нового слота
   */
  async _promptForSlotName() {
    return new Promise((resolve) => {
      new Dialog({
        title: "Новый слот снаряжения",
        content: `<form>
          <div class="form-group">
            <label>Название слота:</label>
            <input type="text" name="slotName" autofocus />
          </div>
        </form>`,
        buttons: {
          create: {
            icon: '<i class="fas fa-check"></i>',
            label: "Создать",
            callback: (html) => {
              const name = html.find('[name="slotName"]').val();
              resolve(name);
            }
          },
          cancel: {
            icon: '<i class="fas fa-times"></i>',
            label: "Отмена",
            callback: () => resolve(null)
          }
        },
        default: "create"
      }).render(true);
    });
  }

  /**
   * Получить локализованное название типа
   */
  _getTypeName(type) {
    const names = {
      'species': 'Вид',
      'origin': 'Происхождение',
      'equipment': 'Снаряжение',
      'attack': 'Атака',
      'ego': 'ЭГО',
      'quality': 'Качество'
    };
    return names[type] || type;
  }
}
