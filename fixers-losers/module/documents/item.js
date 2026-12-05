/**
 * Класс Item для Fixers-Losers
 */
export class FixersLosersItem extends Item {

  /** @override */
  prepareData() {
    super.prepareData();
  }

  /** @override */
  prepareBaseData() {
    // Подготовка базовых данных
  }

  /** @override */
  prepareDerivedData() {
    const itemData = this;
    const systemData = itemData.system;

    // Вызываем специфичные методы подготовки
    if (itemData.type === 'attack') this._prepareAttackData(itemData);
    if (itemData.type === 'equipment') this._prepareEquipmentData(itemData);
  }

  /**
   * Подготовка данных атаки
   */
  _prepareAttackData(itemData) {
    const system = itemData.system;

    // Расчёт стоимости атаки
    if (system.autoCalculateCost !== false) {
      let coinCount = 0;
      for (let color in system.coins) {
        coinCount += system.coins[color] || 0;
      }

      const damageCost = Math.ceil(system.damage / 2);
      system.calculatedCost = coinCount + damageCost;
    }

    // Иконка типа урона
    const damageIcons = {
      slash: "🗡️",
      pierce: "🏹",
      blunt: "🔨"
    };
    system.damageIcon = damageIcons[system.damageType] || "⚔️";
  }

  /**
   * Подготовка данных снаряжения
   */
  _prepareEquipmentData(itemData) {
    const system = itemData.system;

    // Подсчёт стоимости триггеров
    if (system.triggers && system.triggers.length > 0) {
      system.totalCost = this._calculateTriggersCost(system.triggers);
    }
  }

  /**
   * Расчёт стоимости триггеров снаряжения
   */
  _calculateTriggersCost(triggers) {
    let totalCost = 0;

    triggers.forEach(trigger => {
      let cost = 1; // Минимальная стоимость

      // Мультикомпонентный триггер
      if (trigger.components && trigger.components.length > 1) {
        cost += (trigger.components.length - 1);
      }

      // Уникальный статус-эффект
      if (trigger.hasStatusEffect) {
        cost += 1;
      }

      // Монеты
      if (trigger.coinsAdded) {
        cost += trigger.coinsAdded;
      }
      if (trigger.coinsRemoved) {
        cost += trigger.coinsRemoved;
      }

      // Специальные монеты
      if (trigger.specialCoins) {
        const specialColors = ['blue', 'white', 'yellow'];
        specialColors.forEach(color => {
          if (trigger.specialCoins[color]) {
            cost += 2;
          }
        });
      }

      // Влияние на ресурсы
      if (trigger.affectsResources) {
        cost += trigger.resourceCount || 1;
      }

      // Значительное влияние
      if (trigger.majorEffect) {
        cost += 2;
      }

      // Увеличение/уменьшение урона
      if (trigger.damageModifier) {
        cost += 1;
      }

      // Привязка к атаке
      if (trigger.linkedToAttack) {
        cost = Math.max(1, cost - 1);
      }

      // Вред владельцу
      if (trigger.harmsSelf) {
        cost = Math.max(1, cost - 1);
      }

      totalCost += cost;
    });

    return totalCost;
  }

 /**
   * Использовать мгновенное снаряжение
   */
  async use() {
    if (this.type !== 'equipment') return;
    if (this.system.equipmentType !== 'instant') {
      ui.notifications.warn("Это снаряжение не является мгновенным!");
      return;
    }

    const actor = this.actor;
    if (!actor) {
      ui.notifications.warn("Предмет должен принадлежать персонажу!");
      return;
    }

    // Создаем сообщение в чат
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: actor }),
      content: `<div class="fixers-losers-chat item-use">
        <h3>📦 Использование предмета</h3>
        <p><strong>${actor.name}</strong> использует <strong>${this.name}</strong></p>
        <p>${this.system.description}</p>
      </div>`
    });

    // TODO: Применить эффекты предмета

    // --- НОВАЯ ЛОГИКА УДАЛЕНИЯ ---
    if (this.system.isSingleUse) {
      ui.notifications.info(`Предмет "${this.name}" был использован и уничтожен.`);
      // Удаляем предмет из инвентаря актора
      await this.delete(); 
    }
  }

  /**
   * Вывести информацию о снаряжении в чат
   */
  async outputToChat() {
    if (this.type !== 'equipment') return;

    let chatContent = `<div class="fixers-losers-chat item-use">`;
    chatContent += `<h3>📦 ${this.name}</h3>`;

    // Картинка справа
    if (this.img) {
      chatContent += `<img src="${this.img}" style="max-width: 80px; max-height: 80px; float: right; margin-left: 10px; border-radius: 4px; border: 1px solid #c9a841;" />`;
    }

    // Описание
    if (this.system.description) {
      chatContent += `<p style="font-style: italic; color: #ddd;">${this.system.description}</p>`;
    }

    // Тип и слот
    const typeLabel = this.system.equipmentType === 'reactive' ? 'Реактивное' : 'Мгновенное';
    chatContent += `<p><strong>Тип:</strong> <span style="color: #4caf50;">${typeLabel}</span></p>`;

    if (this.system.equipmentType === 'reactive' && this.system.slotType) {
      let slotName = this.system.slotType;
      if (slotName === 'armor') slotName = 'Одежда';
      else if (slotName === 'weapon') slotName = 'Оружие';
      else if (slotName === 'special') slotName = 'Спец-предмет';
      else if (slotName === 'species') slotName = 'Видовое';
      
      chatContent += `<p><strong>Слот:</strong> <span style="color: #2196f3;">${slotName}</span></p>`;
    }

    // Триггеры
    if (this.system.triggers && this.system.triggers.length > 0) {
      chatContent += `<div style="margin-top: 10px; padding-left: 10px; border-left: 2px solid rgba(201, 168, 65, 0.5);">`;
      chatContent += `<h4 style="margin: 0 0 5px 0; font-size: 12px; color: #888;">ТРИГГЕРЫ:</h4>`;
      chatContent += `<ul style="margin: 0; padding-left: 20px; font-size: 12px;">`;
      
      for (let trigger of this.system.triggers) {
        chatContent += `<li style="margin-bottom: 5px;">`;
        chatContent += `<strong>${trigger.name}</strong> <span style="color: #888;">(${trigger.cost} п.)</span>`;
        if (trigger.condition) {
          chatContent += `<div style="color: #aaa; font-style: italic;">Условие: ${trigger.condition}</div>`;
        }
        if (trigger.effect) {
          chatContent += `<div style="color: #ddd;">Эффект: ${trigger.effect}</div>`;
        }
        chatContent += `</li>`;
      }
      chatContent += `</ul></div>`;
    }

    chatContent += `</div>`;

    // Отправляем в чат
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent
    });
  }

  /**
   * Выполнить атаку
   */
  async performAttack(targetActor = null) {
    if (this.type !== 'attack') return;

    const actor = this.actor;
    if (!actor) {
      ui.notifications.warn("Атака должна принадлежать персонажу!");
      return;
    }

    const system = this.system;

    // Проверка света
    const lightCost = system.calculatedCost || system.light || 1;
    if (actor.system.light.value < lightCost) {
      ui.notifications.warn(`Недостаточно света! Требуется: ${lightCost}, доступно: ${actor.system.light.value}`);
      return;
    }

    console.log("=== PERFORM ATTACK DEBUG ===");
    console.log("Actor:", actor.name);
    console.log("Attack:", this.name);
    console.log("Light cost:", lightCost);
    console.log("game.fixerslosers:", game.fixerslosers);

    // Открываем диалог столкновения
    if (!game.fixerslosers || !game.fixerslosers.ClashDialog) {
      ui.notifications.error("ClashDialog не найден! Проверьте инициализацию системы.");
      console.error("game.fixerslosers.ClashDialog is undefined!");
      return;
    }

    const ClashDialog = game.fixerslosers.ClashDialog;
    console.log("Opening ClashDialog...");
    new ClashDialog(actor, this, targetActor).render(true);
  }
}
