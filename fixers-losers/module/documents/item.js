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

    // Противодействие на листе одно, а у НПС его не бывает
    if (this.type === 'counter' && this.parent?.documentName === 'Actor') {
      if (this.parent.type === 'npc' || this.parent.items.some((i) => i.type === 'counter')) {
        ui.notifications.warn(this.parent.type === 'npc'
          ? 'У НПС не бывает противодействий.' : 'У персонажа уже есть противодействие.');
        return false;
      }
    }

    if (this.type === 'status' && (!data.img || data.img === "icons/svg/item-bag.svg")) {
      this.updateSource({ img: DEFAULT_STATUS_ICON });
    }
  }

  /** @override — единственное противодействие персонажа удалить нельзя */
  async _preDelete(options, user) {
    const allowed = await super._preDelete(options, user);
    if (allowed === false) return false;
    if (this.type === 'counter' && this.parent?.type === 'character'
      && this.parent.items.filter((i) => i.type === 'counter').length <= 1) {
      ui.notifications.warn('Противодействие удалить нельзя.');
      return false;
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

    // Голубая монета убрана из системы: сохранённая в старых атаках не учитывается нигде
    delete system.coins?.lightblue;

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

    // Общая стоимость триггеров
    system.totalCost = (system.triggers ?? []).reduce(
      (sum, trigger) => sum + Math.max(0, Math.floor(Number(trigger?.cost) || 0)), 0);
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
    if (this.type === 'counter') return this._outputCounterToChat();
    if (this.type === 'status') return this._outputStatusToChat();
    if (this.type !== 'equipment') return;

    let chatContent = `<div class="fixers-losers-chat item-use">`;
    chatContent += `<h3>${CONFIG.FIXERSLOSERS.uiIcon('box')} ${this.name}</h3>`;

    // Картинка справа
    if (this.img) {
      chatContent += `<img class="fl-chat-img" src="${this.img}" alt="" />`;
    }

    // Описание
    if (this.system.description) {
      chatContent += `<p class="fl-chat-desc">${this.system.description}</p>`;
    }

    // Тип и слот
    const typeLabel = this.system.equipmentType === 'reactive' ? 'Ключевое' : 'Мгновенное';
    chatContent += `<p><strong>Тип:</strong> <span class="fl-chat-tag">${typeLabel}</span></p>`;

    if (this.system.equipmentType === 'reactive' && this.system.slotType) {
      let slotName = this.system.slotType;
      if (slotName === 'armor') slotName = 'Одежда';
      else if (slotName === 'weapon') slotName = 'Оружие';
      else if (slotName === 'special') slotName = 'Спец-предмет';
      
      chatContent += `<p><strong>Слот:</strong> <span class="fl-chat-tag alt">${slotName}</span></p>`;
    }

    // Триггеры
    if (Array.isArray(this.system.triggers) && this.system.triggers.length > 0) {
      chatContent += this._triggersChatHtml(this.system.triggers);
    }

    chatContent += `</div>`;

    // Отправляем в чат
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent
    });

    CONFIG.FIXERSLOSERS.announceUse?.(this.actor, this.name);
  }

  /** HTML-блок триггеров для чата */
  _triggersChatHtml(triggers) {
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    let html = `<div class="fl-chat-sub fl-chat-triggers"><h4>Триггеры</h4>`;
    for (const trigger of triggers) {
      html += `<div class="fl-chat-entry"><div class="fl-chat-entry-head"><span class="fl-chat-entry-name">${esc(trigger.name)}</span><span class="fl-chat-cost" title="Стоимость (п.)">${Number(trigger.cost) || 0}</span></div>`;
      if (trigger.condition) html += `<div class="fl-chat-entry-text"><span class="fl-chat-key cond">Условие</span> ${esc(trigger.condition)}</div>`;
      if (trigger.effect) html += `<div class="fl-chat-entry-text"><span class="fl-chat-key eff">Эффект</span> ${esc(trigger.effect)}</div>`;
      html += `</div>`;
    }
    return `${html}</div>`;
  }

  /**
   * Вывести противодействие в чат
   */
  async _outputCounterToChat() {
    const cfg = CONFIG.FIXERSLOSERS;
    const system = this.system;
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    const type = cfg.counterTypes?.[system.counterType] ? system.counterType : "dodge";

    let chatContent = `<div class="fixers-losers-chat item-use">`;
    chatContent += `<h3>${cfg.uiIcon('counter')} ${esc(this.name)}</h3>`;

    chatContent += `<p><strong>Тип:</strong> ${cfg.uiIcon(type)} ${esc(cfg.counterTypes[type])}</p>`;
    if (system.description) chatContent += `<p class="fl-chat-desc">${esc(system.description)}</p>`;

    if (Array.isArray(system.triggers) && system.triggers.length > 0) {
      chatContent += this._triggersChatHtml(system.triggers);
    }

    chatContent += `</div>`;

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
      chatContent += `<img class="fl-chat-img" src="${this.img}" alt="" />`;
    }

    chatContent += `<p><strong>Тип:</strong> ${typeIcon} ${esc(typeLabel)}</p>`;
    chatContent += `<p><strong>Урон:</strong> ${esc(system.damage)} &nbsp; <strong>Цена:</strong> ${esc(cost)} ${cfg.uiIcon('light')}</p>`;
    if (coinsHtml) chatContent += `<p><strong>Коины:</strong> ${coinsHtml}</p>`;

    if (system.description) {
      chatContent += `<p class="fl-chat-desc">${esc(system.description)}</p>`;
    }

    // Триггеры атаки
    if (Array.isArray(system.triggers) && system.triggers.length > 0) {
      chatContent += `<div class="fl-chat-sub fl-chat-triggers"><h4>Триггеры</h4>`;
      for (const trigger of system.triggers) {
        chatContent += `<div class="fl-chat-entry"><div class="fl-chat-entry-head"><span class="fl-chat-entry-name">${esc(trigger.name)}</span><span class="fl-chat-cost" title="Стоимость (п.)">${Number(trigger.cost) || 0}</span></div>`;
        if (trigger.condition) chatContent += `<div class="fl-chat-entry-text"><span class="fl-chat-key cond">Условие</span> ${esc(trigger.condition)}</div>`;
        if (trigger.effect) chatContent += `<div class="fl-chat-entry-text"><span class="fl-chat-key eff">Эффект</span> ${esc(trigger.effect)}</div>`;
        chatContent += `</div>`;
      }
      chatContent += `</div>`;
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
        <h3><img class="fl-chat-status-icon" src="${statusIcon(this)}" alt="" /> ${escapeHtml(this.name)}</h3>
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
    const lightCost = system.calculatedCost || system.light || 0;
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
