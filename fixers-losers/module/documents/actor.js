/**
 * Класс Actor для Fixers-Losers
 */
export class FixersLosersActor extends Actor {

  /** @override */
  prepareData() {
    super.prepareData();
  }

  /**
   * Выдохся ли персонаж: выгорание строго выше максимума.
   * Пока это так, персонаж получает в два раза больше урона и теряет
   * сразу две монеты при проигрыше в раунде столкновения.
   * @type {boolean}
   */
  get isBurnedOut() {
    if (this.type !== 'character') return false;
    const burnout = this.system?.burnout;
    return (Number(burnout?.value) || 0) > (Number(burnout?.max) || 0);
  }

  /** Множитель получаемого урона: ×2 при переполненном выгорании */
  get damageTakenMultiplier() {
    return this.isBurnedOut ? 2 : 1;
  }

  /** @override — у нового персонажа сразу есть противодействие */
  async _onCreate(data, options, userId) {
    super._onCreate(data, options, userId);
    if (userId === game.user.id && !this.pack) await this.ensureCounter();
  }

  /** Создать противодействие персонажу, у которого его нет */
  async ensureCounter() {
    if (this.type !== 'character' || this.items.some((i) => i.type === 'counter')) return;
    await this.createEmbeddedDocuments('Item', [
      { name: 'Противодействие', type: 'counter', system: { counterType: 'dodge' } }
    ]);
  }

  /** @override */
  prepareBaseData() {
    // Подготовка базовых данных перед применением эффектов
  }

  /** @override */
  prepareDerivedData() {
    const actorData = this;
    const systemData = actorData.system;
    const flags = actorData.flags.fixerslosers || {};

    // Скорость — диапазон, из которого в бою бросается инициатива каждого действия
    systemData.speed = { min: systemData.speed?.min ?? 1, max: systemData.speed?.max ?? 6 };

    // Вызываем специфичные методы подготовки
    if (actorData.type === 'character') this._prepareCharacterData(actorData);
    if (actorData.type === 'npc') this._prepareNpcData(actorData);
  }

  /**
   * Подготовка данных персонажа игрока
   */
  _prepareCharacterData(actorData) {
    const system = actorData.system;

    // Расчёт максимального здоровья
    system.health.max = system.health.strips * system.health.perStrip;

    // Расчёт количества чёрных монет от выгорания
    system.burnout.blackCoins = Math.floor(system.burnout.value / 3);

    // Расчёт количества травм
    const currentHP = system.health.value;
    const perStrip = system.health.perStrip;
    const totalStrips = system.health.strips;

    // Определяем сколько полосок потеряно
    let lostStrips = 0;
    for (let i = 0; i < totalStrips; i++) {
      const stripMax = (i + 1) * perStrip;
      const stripMin = i * perStrip;
      if (currentHP <= stripMin) {
        lostStrips++;
      }
    }

    // Количество активных травм (не может превышать количество потерянных полосок)
    system.health.activeTrauma = Math.min(system.health.trauma, lostStrips);

    // Расчёт стоимости атак
    if (system.attacks && system.attacks.list) {
      system.attacks.list.forEach(attack => {
        if (attack.autoCalculateCost !== false) {
          attack.calculatedCost = this._calculateAttackCost(attack);
        }
      });
    }
  }

  /**
   * Подготовка данных НПС
   */
  _prepareNpcData(actorData) {
    const system = actorData.system;

    // Расчёт максимального здоровья
    system.health.max = system.health.strips * system.health.perStrip;
  }

  /**
   * Расчёт стоимости атаки в свете
   * Формула: количество монет + (урон / 2)
   */
  _calculateAttackCost(attack) {
    if (!attack.coins) return 1;

    let coinCount = 0;
    for (let color in attack.coins) {
      coinCount += attack.coins[color] || 0;
    }

    const damageCost = Math.ceil(attack.damage / 2);
    return coinCount + damageCost;
  }

  /**
   * Добавить рвение персонажу
   */
  async addZeal(amount = 1, reason = "") {
    if (this.type !== 'character') return;

    const system = this.system;
    const newValue = Math.min(system.zeal.value + amount, system.zeal.max);

    await this.update({
      "system.zeal.value": newValue
    });

    // Отправить сообщение в чат
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<div class="fixers-losers-chat inspiration">
        <h3>${CONFIG.FIXERSLOSERS.coinImg('orange')} Получено рвение</h3>
        <p><strong>${this.name}</strong> получает ${amount} рвение.</p>
        ${reason ? `<p><em>Причина: ${reason}</em></p>` : ''}
        <p>Текущее рвение: ${newValue} / ${system.zeal.max}</p>
      </div>`
    });
  }

  /**
   * Убрать рвение (исправление лишнего). Только уменьшает текущее значение:
   * лимит и счётчик «использовано» не меняются, в отличие от spendZeal.
   */
  async removeZeal(amount = 1) {
    if (this.type !== 'character') return;

    const system = this.system;
    if (system.zeal.value <= 0) {
      ui.notifications.warn("У персонажа нет рвения, нечего убирать!");
      return false;
    }

    await this.update({
      "system.zeal.value": Math.max(0, system.zeal.value - amount)
    });

    return true;
  }

  /**
   * Использовать рвение (добавляет выгорание)
   */
  async spendZeal(amount = 1) {
    if (this.type !== 'character') return;

    const system = this.system;
    if (system.zeal.value < amount) {
      ui.notifications.warn("Недостаточно рвения!");
      return false;
    }

    // Уменьшаем и лимит, и текущее значение
    const newMax = Math.max(0, system.zeal.max - amount);
    const newValue = Math.max(0, system.zeal.value - amount);
    const newSpent = system.zeal.spent + amount;

    await this.update({
      "system.zeal.value": newValue,
      "system.zeal.max": newMax,
      "system.zeal.spent": newSpent
    });

    return true;
  }

  /**
   * Оранжевая монета вытянута или разбита: убрать рвение и на столько же снизить его лимит.
   * В отличие от spendZeal, не требует наличия рвения: если оно уже на нуле,
   * лимит всё равно снижается. Выгорание здесь не начисляется: оно считается
   * один раз по итогам столкновения (см. ClashDialog).
   * @returns {Promise<boolean>} true, если рвение у персонажа было изменено
   */
  async breakZealCoin(amount = 1) {
    if (this.type !== 'character') return false;

    const zeal = this.system.zeal;
    await this.update({
      "system.zeal.value": Math.max(0, zeal.value - amount),
      "system.zeal.max": Math.max(0, zeal.max - amount),
      "system.zeal.spent": (zeal.spent || 0) + amount
    });

    return true;
  }

  /**
   * Вернуть рвение, потерянное через breakZealCoin (при сбросе столкновения).
   */
  async restoreZealCoin(amount = 1) {
    if (this.type !== 'character' || amount <= 0) return false;

    const zeal = this.system.zeal;
    await this.update({
      "system.zeal.value": zeal.value + amount,
      "system.zeal.max": zeal.max + amount,
      "system.zeal.spent": Math.max(0, (zeal.spent || 0) - amount)
    });

    return true;
  }

  /**
   * Добавить выгорание
   */
  async addBurnout(amount = 1, reason = "") {
    if (this.type !== 'character') return;

    const system = this.system;
    const newValue = Math.min(system.burnout.value + amount, 99); // Технический лимит

    await this.update({
      "system.burnout.value": newValue
    });

    // Проверка на выдох
    if (newValue > system.burnout.max) {
      ui.notifications.warn(`${this.name} выдохся! Выгорание превысило лимит.`);

      ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<div class="fixers-losers-chat burnout">
          <h3>${CONFIG.FIXERSLOSERS.coinImg('black')} Выдохся!</h3>
          <p><strong>${this.name}</strong> выдохся от избыточного выгорания!</p>
          <p>Выгорание: <strong>${newValue}</strong> / ${system.burnout.max}</p>
          <p>Понизьте выгорание расходниками или дождитесь конца сцены. <strong>Пока выгорание переполнено, персонаж</strong>:</p>
          <p class="fl-chat-desc">${CONFIG.FIXERSLOSERS.uiIcon('trauma')} Будет получать в два раза больше урона; ${CONFIG.FIXERSLOSERS.coinImg('green')} Будет терять сразу две монеты вместо одной; ${CONFIG.FIXERSLOSERS.uiIcon('light')} Лишится регенерации света в начале круга</p>
        </div>`
      });
    }
  }

  /**
   * Очистить выгорание
   */
  async clearBurnout(amount) {
    if (this.type !== 'character') return;

    const system = this.system;
    const newValue = Math.max(0, system.burnout.value - amount);

    await this.update({
      "system.burnout.value": newValue
    });
  }

  /**
   * Изменить разум
   */
  async changeSanity(amount, reason = "") {
    if (this.type !== 'character') return;

    const system = this.system;
    const newValue = Math.max(system.sanity.min, Math.min(system.sanity.max, system.sanity.value + amount));

    await this.update({
      "system.sanity.value": newValue
    });

    // Проверка на пределы разума
    if (newValue === system.sanity.min || newValue === system.sanity.max) {
      const type = newValue === system.sanity.min ? "Искажение" : "ЭГО";

      ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<div class="fixers-losers-chat sanity-limit">
          <h3>${CONFIG.FIXERSLOSERS.uiIcon('warning')} Предел разума достигнут!</h3>
          <p><strong>${this.name}</strong> достиг ${newValue === system.sanity.min ? 'нижнего' : 'верхнего'} предела разума!</p>
          <p>Возможна манифестация: <strong>${type}</strong></p>
          ${reason ? `<p><em>${reason}</em></p>` : ''}
        </div>`
      });
    }
  }

  /**
   * Получить урон
   * @param {number} amount
   * @param {string} [source]
   * @param {object} [options]
   * @param {boolean} [options.ignoreBurnout=false] Не удваивать урон, даже если персонаж выдохся
   *   (для ручных правок здоровья, а не настоящего урона)
   */
  async takeDamage(amount, source = "", { ignoreBurnout = false } = {}) {
    const system = this.system;

    // Выдохшийся персонаж (выгорание выше максимума) получает двойной урон от любых источников
    if (amount > 0 && !ignoreBurnout) amount *= this.damageTakenMultiplier;

    const newValue = Math.max(0, system.health.value - amount);
    const oldValue = system.health.value;

    // Проверка на пересечение порога полоски здоровья
    const perStrip = system.health.perStrip;

    // Определяем номер полоски (считая с 1)
    // Полоска = ceil(hp / perStrip)
    // 30/10 = 3, 29/10 = 2.9 -> ceil = 3
    // 21/10 = 2.1 -> ceil = 3
    // 20/10 = 2.0 -> ceil = 2  <- переход!
    const oldStrip = oldValue > 0 ? Math.ceil(oldValue / perStrip) : 0;
    const newStrip = newValue > 0 ? Math.ceil(newValue / perStrip) : 0;

    // Травма добавляется только когда переходим на следующую полоску вниз
    const traumaGained = oldStrip > newStrip && newStrip > 0 && this.type === 'character';

    const updateData = {
      "system.health.value": newValue
    };

    if (traumaGained) {
      // Получена травма — увеличиваем счётчик
      updateData["system.health.trauma"] = system.health.trauma + 1;

      ui.notifications.warn(`${this.name} получил травму!`);

      ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: this }),
        content: `<div class="fixers-losers-chat trauma">
          <h3>${CONFIG.FIXERSLOSERS.uiIcon('trauma')} Травма!</h3>
          <p><strong>${this.name}</strong> потерял полоску здоровья и получает травму!</p>
          <p>Здоровье: ${newValue} / ${system.health.max}</p>
          <p>Травмы: ${system.health.trauma + 1}</p>
          <p><em>+1 ${CONFIG.FIXERSLOSERS.coinImg('red')} красная монета ко всем проверкам до конца заказа</em></p>
        </div>`
      });
    }

    await this.update(updateData);

    // Проверка на смерть
    if (newValue === 0) {
      this._handleDeath();
    }
  }

  /**
   * Восстановить здоровье
   */
  async healDamage(amount) {
    const system = this.system;
    const newValue = Math.min(system.health.max, system.health.value + amount);

    await this.update({
      "system.health.value": newValue
    });
  }

  /**
   * Обработка смерти/края гибели
   */
  _handleDeath() {
    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<div class="fixers-losers-chat death">
        <h3>${CONFIG.FIXERSLOSERS.uiIcon('death')} На краю гибели!</h3>
        <p><strong>${this.name}</strong> находится на грани смерти!</p>
        ${this.type === 'character' ? `
          <p>Вы можете:</p>
          <ul>
            <li><strong>Принять судьбу</strong> - персонаж погибает</li>
            <li><strong>Дотронуться до света</strong> - восстановить 1 полоску HP, убрать 1 травму, но потерять 4 разума</li>
          </ul>
        ` : '<p>НПС побеждён!</p>'}
      </div>`
    });
  }

  /**
   * Отвергнуть смерть (коснуться света)
   */
  async rejectDeath() {
    if (this.type !== 'character') return;

    const system = this.system;

    await this.update({
      "system.health.value": system.health.perStrip,
      "system.health.trauma": system.health.trauma - 1,
      "system.sanity.value": system.sanity.value - 4
    });

    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<div class="fixers-losers-chat reject-death">
        <h3>${CONFIG.FIXERSLOSERS.uiIcon('touchLight')} Прикосновение к свету!</h3>
        <p><strong>${this.name}</strong> отвергает смерть!</p>
        <p>Восстановлено: 1 полоска здоровья</p>
        <p>Убрана травма</p>
        <p>Разум: ${system.sanity.value - 4}</p>
      </div>`
    });

    CONFIG.FIXERSLOSERS.announce?.(this, "Прикосновение к свету");
  }

  /**
   * Отдых
   * @param {Array} choices - массив выборов: 'health', 'burnout', или 'trauma'
   * @param {Boolean} comfortable - был ли отдых комфортным
   * @param {Boolean} safe - был ли отдых безопасным
   * @param {Boolean} canAfford - мог ли персонаж позволить себе отдых
   */
  async rest(choices = [], comfortable = false, safe = false, canAfford = false) {
    if (this.type !== 'character') return;

    const system = this.system;
    let healAmount = 0;
    let burnoutClear = 0;
    let traumaRemoved = 0;

    // Обрабатываем выборы игрока
    for (const choice of choices) {
      switch (choice) {
        case 'health':
          healAmount += 5;
          break;
        case 'burnout':
          burnoutClear += 2;
          break;
        case 'trauma':
          // Проверка на протезника или особые способности
          // Пока разрешаем всем, но можно добавить проверку
          traumaRemoved += 1;
          break;
      }
    }

    // Применяем восстановление
    const updateData = {};

    if (healAmount > 0) {
      const newHealth = Math.min(system.health.max, system.health.value + healAmount);
      updateData["system.health.value"] = newHealth;
    }

    if (burnoutClear > 0) {
      const newBurnout = Math.max(0, system.burnout.value - burnoutClear);
      updateData["system.burnout.value"] = newBurnout;
    }

    if (traumaRemoved > 0) {
      const newTrauma = Math.max(0, system.health.trauma - traumaRemoved);
      updateData["system.health.trauma"] = newTrauma;
    }

    await this.update(updateData);

    // Формируем сообщение в чат
    const ico = (k) => CONFIG.FIXERSLOSERS.uiIcon(k);
    let recoveryText = '';
    if (healAmount > 0) recoveryText += `<p>${ico('healthHeal')} Восстановлено здоровья: ${healAmount}</p>`;
    if (burnoutClear > 0) recoveryText += `<p>${ico('burnout')} Убрано выгорания: ${burnoutClear}</p>`;
    if (traumaRemoved > 0) recoveryText += `<p>${ico('trauma')} Убрано травм: ${traumaRemoved}</p>`;

    ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this }),
      content: `<div class="fixers-losers-chat rest">
        <h3>${ico('rest')} Отдых</h3>
        <p><strong>${this.name}</strong> отдыхает.</p>
        <p>Комфортно: ${comfortable ? '✓' : '✗'}</p>
        <p>Безопасно: ${safe ? '✓' : '✗'}</p>
        <p>Можете позволить: ${canAfford ? '✓' : '✗'}</p>
        ${recoveryText}
        <p>Текущее здоровье: ${system.health.value} / ${system.health.max}</p>
        <p>Текущее выгорание: ${system.burnout.value} / ${system.burnout.max}</p>
        <p>Текущие травмы: ${system.health.trauma}</p>
      </div>`
    });

    CONFIG.FIXERSLOSERS.announce?.(this, "Отдых");
  }
}
