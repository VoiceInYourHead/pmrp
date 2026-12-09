import { DEFAULT_STATUS_ICON, statusIcon, escapeHtml } from "../sheets/statuses.js";

/**
 * Класс Item для Fixers-Losers
 */
export class FixersLosersItem extends Item {

  /** @override — у статус-эффекта своя иконка по умолчанию */
  static getDefaultArtwork(itemData) {
    if (itemData?.type === 'status') return { img: DEFAULT_STATUS_ICON };
    return super.getDefaultArtwork(itemData);
  }

  /** @override */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;

    if (this.type === 'status' && (!data.img || data.img === "icons/svg/item-bag.svg")) {
      this.updateSource({ img: DEFAULT_STATUS_ICON });
    }
  }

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

    // Иконка типа урона (HTML-картинка; в шаблонах выводится через {{{ }}})
    const icon = (key) => CONFIG.FIXERSLOSERS.uiIcon(key);
    const damageIcons = {
      slash: icon('slash'),
      pierce: icon('pierce'),
      blunt: icon('blunt')
    };
    system.damageIcon = damageIcons[system.damageType] || icon('attack');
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
        <h3>${CONFIG.FIXERSLOSERS.uiIcon('box')} Использование предмета</h3>
        <p><strong>${actor.name}</strong> использует <strong>${this.name}</strong></p>
        <p>${this.system.description}</p>
      </div>`
    });

    // TODO: Применить эффекты предмета

    CONFIG.FIXERSLOSERS.announceUse?.(actor, this.name);

    // --- НОВАЯ ЛОГИКА УДАЛЕНИЯ ---
    if (this.system.isSingleUse) {
      ui.notifications.info(`Предмет "${this.name}" был использован и уничтожен.`);
      // Удаляем предмет из инвентаря актора
      await this.delete({ flSilent: true });
    }
  }

  /**
   * Вывести информацию о снаряжении в чат
   */
  async outputToChat() {
    if (this.type === 'attack') return this._outputAttackToChat();
    if (this.type === 'status') return this._outputStatusToChat();
    if (this.type !== 'equipment') return;

    let chatContent = `<div class="fixers-losers-chat item-use">`;
    chatContent += `<h3>${CONFIG.FIXERSLOSERS.uiIcon('box')} ${this.name}</h3>`;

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

    CONFIG.FIXERSLOSERS.announceUse?.(this.actor, this.name);
  }

  /**
   * Вывести информацию об атаке в чат
   */
  async _outputAttackToChat() {
    const cfg = CONFIG.FIXERSLOSERS;
    const system = this.system;
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    const type = system.damageType;
    const typeIcon = cfg.uiIcon(["slash", "pierce", "blunt"].includes(type) ? type : "attack");
    const typeLabel = cfg.damageTypes?.[type] ?? type ?? "";
    const cost = system.calculatedCost ?? system.light ?? 0;

    // Коины (каждый цвет повторяется по количеству)
    let coinsHtml = "";
    for (const color of Object.keys(cfg.coinColors)) {
      const count = Math.max(0, Math.floor(Number(system.coins?.[color]) || 0));
      for (let i = 0; i < count; i++) coinsHtml += cfg.coinImg(color);
    }

    let chatContent = `<div class="fixers-losers-chat item-use">`;
    chatContent += `<h3>${cfg.uiIcon('attack')} ${esc(this.name)}</h3>`;

    // Картинка справа (если задана своя)
    if (this.img && this.img !== "icons/svg/item-bag.svg") {
      chatContent += `<img src="${this.img}" style="max-width: 80px; max-height: 80px; float: right; margin-left: 10px; border-radius: 4px; border: 1px solid #c9a841;" />`;
    }

    chatContent += `<p><strong>Тип:</strong> ${typeIcon} ${esc(typeLabel)}</p>`;
    chatContent += `<p><strong>Урон:</strong> ${esc(system.damage)} &nbsp; <strong>Цена:</strong> ${esc(cost)} ${cfg.uiIcon('light')}</p>`;
    if (coinsHtml) chatContent += `<p><strong>Коины:</strong> ${coinsHtml}</p>`;

    if (system.description) {
      chatContent += `<p style="font-style: italic; color: #ddd;">${esc(system.description)}</p>`;
    }

    // Привязанное снаряжение (по ID или названию)
    const link = String(system.linkedEquipment ?? "").trim();
    if (link && this.actor) {
      const lower = link.toLowerCase();
      const linked = this.actor.items.find(i => i.type === 'equipment' &&
        (i.id === link || String(i.name ?? "").trim().toLowerCase() === lower));
      if (linked) {
        chatContent += `<div style="margin-top: 10px; padding-left: 10px; border-left: 2px solid rgba(201, 168, 65, 0.5);">`;
        chatContent += `<p style="margin: 0;"><strong>${cfg.uiIcon('box')} ${esc(linked.name)}</strong></p>`;
        if (linked.system.description) {
          chatContent += `<p style="margin: 4px 0 0 0; font-style: italic; color: #ddd;">${esc(linked.system.description)}</p>`;
        }
        chatContent += `</div>`;
      }
    }

    chatContent += `</div>`;

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent
    });

    CONFIG.FIXERSLOSERS.announceUse?.(this.actor, this.name);
  }

  /**
   * Вывести статус-эффект в чат: название, количество, описание
   */
  async _outputStatusToChat() {
    const description = String(this.system.description ?? "").trim();
    const count = Number(this.system.count) || 0;

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: `<div class="fixers-losers-chat item-use">
        <h3><img src="${statusIcon(this)}" style="width: 20px; height: 20px; vertical-align: middle;" /> ${escapeHtml(this.name)}</h3>
        <p><strong>Количество:</strong> ${count}</p>
        ${description ? `<p>${escapeHtml(description)}</p>` : `<p><em>Описание не указано.</em></p>`}
      </div>`
    });

    CONFIG.FIXERSLOSERS.announceUse?.(this.actor, this.name);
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

    const { ClashDialog, ClashBroadcast } = game.fixerslosers;

    // Спрашиваем, открыть окно глобально (для всех участников сессии) или локально (только для себя)
    const mode = ClashBroadcast ? await ClashBroadcast.chooseMode() : "local";
    if (!mode) return;

    if (mode === "global") {
      console.log("Opening ClashDialog globally...");
      ClashBroadcast.start(actor, this, targetActor);
    } else {
      console.log("Opening ClashDialog locally...");
      new ClashDialog(actor, this, targetActor).render(true);
    }
  }
}
