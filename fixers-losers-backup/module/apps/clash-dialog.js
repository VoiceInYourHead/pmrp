/**
 * Диалог для столкновений с раундовой системой и детальным логгированием
 */
export class ClashDialog extends Application {

  constructor(actor, attack, target = null, options = {}) {
    super(options);
    this.actor = actor;
    this.attack = attack;
    this.target = target;

    // Состояние столкновения
    this.coinPool = {
      green: 1,
      red: 1,
      orange: 0,
      black: 0,
      white: 0,
      yellow: 0,
      blue: 0,
      lightblue: 0
    };

    // Инициализация из атаки
    if (this.attack && this.attack.system.coins) {
      for (let color in this.attack.system.coins) {
        this.coinPool[color] = (this.coinPool[color] || 0) + this.attack.system.coins[color];
      }
    }

    // История
    this.history = [
      { color: 'green', reason: 'Базовая монета игрока' },
      { color: 'red', reason: 'Базовая монета мастера' }
    ];

    if (this.attack) {
      this.history.push({
        color: 'mixed',
        reason: `Атака: ${this.attack.name}`,
        details: this._getAttackCoinsString()
      });
    }

    // Раунды
    this.rounds = [];
    this.currentRound = 0;
    this.clashComplete = false;

    this.limit = 12;
  }

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "clash-dialog"],
      template: "systems/fixers-losers/templates/apps/clash-dialog.html",
      width: 700,
      height: "auto",
      title: "Столкновение",
      resizable: true
    });
  }

  /** @override */
  getData() {
    const totalCoins = this._getTotalCoins();
    const playerCoins = this._getPlayerCoins();
    const masterCoins = this._getMasterCoins();

    return {
      actor: this.actor,
      attack: this.attack,
      target: this.target,
      coinPool: this.coinPool,
      history: this.history,
      rounds: this.rounds,
      currentRound: this.currentRound,
      clashComplete: this.clashComplete,
      limit: this.limit,
      totalCoins: totalCoins,
      playerCoins: playerCoins,
      masterCoins: masterCoins,
      overLimit: totalCoins > this.limit,
      canStartRound: totalCoins > 0 && !this.clashComplete,
      config: CONFIG.FIXERSLOSERS
    };
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    html.find('.add-coin').click(this._onAddCoin.bind(this));
    html.find('.remove-coin').click(this._onRemoveCoin.bind(this));
    html.find('.start-round').click(this._onStartRound.bind(this));
    html.find('.finalize-clash').click(this._onFinalizeClash.bind(this));
    html.find('.clear-pool').click(this._onClearPool.bind(this));
  }

  /**
   * Добавить монету
   */
  async _onAddCoin(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const color = button.dataset.color;

    const reason = await this._promptForReason(`Добавление ${CONFIG.FIXERSLOSERS.coinColors[color].label} монеты`);
    if (!reason) return;

    const totalCoins = this._getTotalCoins();
    const ignoresLimit = ['white', 'blue', 'lightblue'].includes(color);

    if (totalCoins >= this.limit && !ignoresLimit) {
      ui.notifications.warn(`Достигнут лимит монет (${this.limit})!`);
      return;
    }

    this.coinPool[color] = (this.coinPool[color] || 0) + 1;
    this.history.push({
      color: color,
      reason: reason,
      timestamp: Date.now()
    });

    this.render(false);
  }

  /**
   * Удалить монету
   */
  _onRemoveCoin(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const color = button.dataset.color;

    if ((this.coinPool[color] || 0) > 0) {
      this.coinPool[color]--;

      for (let i = this.history.length - 1; i >= 0; i--) {
        if (this.history[i].color === color && !this.history[i].isBase) {
          this.history.splice(i, 1);
          break;
        }
      }

      this.render(false);
    }
  }

  /**
   * Начать раунд столкновения
   */
  async _onStartRound(event) {
    event.preventDefault();

    const totalCoins = this._getTotalCoins();
    if (totalCoins === 0) {
      ui.notifications.warn("В мешке нет монет!");
      return;
    }

    this.currentRound++;

    // Создаём массив всех монет
    const allCoins = [];
    for (let color in this.coinPool) {
      for (let i = 0; i < this.coinPool[color]; i++) {
        allCoins.push(color);
      }
    }

    // Вытягиваем случайную монету
    const drawnCoin = allCoins[Math.floor(Math.random() * allCoins.length)];
    const colorConfig = CONFIG.FIXERSLOSERS.coinColors[drawnCoin];

    console.log("=== CLASH DEBUG ===");
    console.log("Мешок до вытягивания:", JSON.stringify(this.coinPool));
    console.log("Вытянута монета:", drawnCoin, colorConfig.emoji);

    // Определяем владельца вытянутой монеты
    let roundWinner = null;
    if (['green', 'orange'].includes(drawnCoin)) {
      roundWinner = 'player';
    } else if (['red', 'black', 'yellow'].includes(drawnCoin)) {
      roundWinner = 'master';
    }

    console.log("Победитель раунда:", roundWinner);

    // ВАЖНО: Вытянутая монета возвращается владельцу
    // Удаляем случайную монету ПРОТИВНИКА
    let removedCoin = null;

    // Жёлтая монета НЕ разбивает монеты игрока, только добавляет красные
    const isYellowCoin = drawnCoin === 'yellow';

    if (roundWinner === 'player') {
      // Игрок вытянул свою монету - убираем монету МАСТЕРА
      console.log("Игрок победил - убираем монету мастера");
      removedCoin = this._removeOpponentCoin(['red', 'black', 'yellow']);
    } else if (roundWinner === 'master' && !isYellowCoin) {
      // Мастер вытянул свою монету - убираем монету ИГРОКА
      // НО: жёлтая монета НЕ разбивает монеты игрока
      console.log("Мастер победил - убираем монету игрока");
      removedCoin = this._removeOpponentCoin(['green', 'orange']);
    } else if (isYellowCoin) {
      console.log("Жёлтая монета - не разбиваем монеты игрока");
    }

    if (removedCoin) {
      console.log("Удалена монета:", removedCoin.color, removedCoin.emoji);
    }
    console.log("Мешок после удаления:", JSON.stringify(this.coinPool));

    // Обработка специальных монет
    let specialEffect = null;
    if (drawnCoin === 'orange') {
      // Оранжевая ломается после победы
      this.coinPool[drawnCoin]--;
      specialEffect = "🟠 Оранжевая монета разбита (игрок получит выгорание)";
    } else if (drawnCoin === 'blue') {
      // Синяя монета
      specialEffect = "🔵 Синяя монета активирована: добавляем 2 зелёных";
      this.coinPool.green += 2;
    } else if (drawnCoin === 'yellow') {
      // Жёлтая монета
      specialEffect = "🟡 Жёлтая монета активирована: добавляем 2 красных";
      this.coinPool.red += 2;
      this.coinPool.yellow--;
    } else if (drawnCoin === 'white') {
      // Белая монета
      specialEffect = "⚪ Белая монета активирована: сброс всех монет кроме базовых";
      this._resetToBase();
    } else if (drawnCoin === 'lightblue') {
      // Голубая монета
      specialEffect = "🩵 Голубая монета активирована: столкновение завершается, урон делится";
      this.clashComplete = true;
    }

    // Записываем раунд
    const roundData = {
      number: this.currentRound,
      drawnCoin: drawnCoin,
      drawnCoinEmoji: colorConfig.emoji,
      drawnCoinLabel: colorConfig.label,
      roundWinner: roundWinner,
      removedCoin: removedCoin,
      specialEffect: specialEffect,
      poolAfter: { ...this.coinPool }
    };

    this.rounds.push(roundData);

    // Проверяем условия завершения
    const playerCoinsLeft = this._getPlayerCoins();
    const masterCoinsLeft = this._getMasterCoins();

    // Проверяем, остались ли у мастера только жёлтые монеты
    const masterOnlyYellow = (this.coinPool.red || 0) === 0 &&
                             (this.coinPool.black || 0) === 0 &&
                             (this.coinPool.yellow || 0) > 0;

    if (playerCoinsLeft === 0 && masterCoinsLeft === 0) {
      this.clashComplete = true;
      roundData.result = "Ничья";
    } else if (playerCoinsLeft === 0) {
      this.clashComplete = true;
      roundData.result = "Мастер побеждает";
    } else if (masterCoinsLeft === 0 || masterOnlyYellow) {
      this.clashComplete = true;
      roundData.result = "Игрок побеждает";
      if (masterOnlyYellow) {
        roundData.result += " (у мастера остались только жёлтые монеты)";
      }
    }

    this.render(false);

    // Уведомление
    if (this.clashComplete) {
      ui.notifications.info(`Столкновение завершено! Результат: ${roundData.result}`);
    }
  }

  /**
   * Завершить столкновение и отправить в чат
   */
  async _onFinalizeClash(event) {
    event.preventDefault();

    const chatContent = await this._generateChatMessage();

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent,
      type: CONST.CHAT_MESSAGE_TYPES.OTHER
    });

    // Применяем последствия
    await this._applyClashResults();

    this.close();
  }

  /**
   * Очистить мешок
   */
  _onClearPool(event) {
    event.preventDefault();

    this.coinPool = {
      green: 1,
      red: 1,
      orange: 0,
      black: 0,
      white: 0,
      yellow: 0,
      blue: 0,
      lightblue: 0
    };

    this.history = [
      { color: 'green', reason: 'Базовая монета игрока', isBase: true },
      { color: 'red', reason: 'Базовая монета мастера', isBase: true }
    ];

    this.rounds = [];
    this.currentRound = 0;
    this.clashComplete = false;

    this.render(false);
  }

  /**
   * Удалить случайную монету противника
   */
  _removeOpponentCoin(colors) {
    console.log("_removeOpponentCoin вызван с цветами:", colors);
    console.log("Мешок до удаления:", JSON.stringify(this.coinPool));

    const availableCoins = [];

    for (let color of colors) {
      for (let i = 0; i < (this.coinPool[color] || 0); i++) {
        availableCoins.push(color);
      }
    }

    console.log("Доступные монеты противника:", availableCoins);

    if (availableCoins.length === 0) return null;

    const removedColor = availableCoins[Math.floor(Math.random() * availableCoins.length)];
    console.log("Выбран для удаления цвет:", removedColor);

    this.coinPool[removedColor]--;
    console.log("Мешок после удаления:", JSON.stringify(this.coinPool));

    return {
      color: removedColor,
      emoji: CONFIG.FIXERSLOSERS.coinColors[removedColor].emoji,
      label: CONFIG.FIXERSLOSERS.coinColors[removedColor].label
    };
  }

  /**
   * Сброс к базовым монетам (белая монета)
   */
  _resetToBase() {
    this.coinPool = {
      green: 1,
      red: 1,
      orange: 0,
      black: 0,
      white: 0, // Белая монета удаляется после использования
      yellow: 0,
      blue: this.coinPool.blue, // Синяя остаётся
      lightblue: this.coinPool.lightblue // Голубая остаётся
    };
  }

  /**
   * Генерация сообщения для чата
   */
  async _generateChatMessage() {
    let html = `<div class="fixers-losers-chat clash-result">`;
    html += `<h3>⚔️ Столкновение</h3>`;

    // Участники
    html += `<p><strong>Атакующий:</strong> ${this.actor.name}</p>`;
    if (this.attack) {
      html += `<p><strong>Атака:</strong> ${this.attack.name}</p>`;
      html += `<p><strong>Урон:</strong> ${this.attack.system.damage} (${CONFIG.FIXERSLOSERS.damageTypes[this.attack.system.damageType]})</p>`;
    }
    if (this.target) {
      html += `<p><strong>Цель:</strong> ${this.target.name}</p>`;
    }

    // Начальный состав
    html += `<div class="initial-pool">`;
    html += `<h4>📦 Начальный состав мешка:</h4>`;
    html += `<ul>`;
    for (let item of this.history) {
      if (item.color === 'mixed') {
        html += `<li><strong>${item.reason}</strong>`;
        if (item.details) html += `: ${item.details}`;
        html += `</li>`;
      } else {
        const colorConfig = CONFIG.FIXERSLOSERS.coinColors[item.color];
        html += `<li>${colorConfig.emoji} ${colorConfig.label}: <em>${item.reason}</em></li>`;
      }
    }
    html += `</ul>`;
    html += `</div>`;

    // Раунды
    if (this.rounds.length > 0) {
      html += `<div class="clash-rounds">`;
      html += `<h4>🎯 Раунды столкновения:</h4>`;

      for (let round of this.rounds) {
        html += `<div class="round">`;
        html += `<h5>⚔️ Раунд ${round.number}</h5>`;
        html += `<p><strong>Вытянута:</strong> ${round.drawnCoinEmoji} ${round.drawnCoinLabel}</p>`;

        if (round.roundWinner) {
          html += `<p><strong>Победитель раунда:</strong> ${round.roundWinner === 'player' ? '🟢 Игрок' : '🔴 Мастер'}</p>`;
        }

        if (round.removedCoin) {
          html += `<p><strong>Разбито:</strong> ${round.removedCoin.emoji} ${round.removedCoin.label}</p>`;
        }

        if (round.specialEffect) {
          html += `<p class="special-effect">${round.specialEffect}</p>`;
        }

        html += `<p><strong>Остаток:</strong> ${this._formatPoolString(round.poolAfter)}</p>`;

        if (round.result) {
          html += `<p class="round-result"><strong>Результат:</strong> ${round.result}</p>`;
        }

        html += `</div>`;
      }

      html += `</div>`;
    }

    html += `</div>`;

    return html;
  }

  /**
   * Применить результаты столкновения
   */
  async _applyClashResults() {
    if (!this.clashComplete || this.rounds.length === 0) return;

    const finalRound = this.rounds[this.rounds.length - 1];
    const playerCoinsLeft = this._getPlayerCoins();
    const masterCoinsLeft = this._getMasterCoins();

    // Определяем победителя
    let winner = null;
    if (playerCoinsLeft > 0 && masterCoinsLeft === 0) {
      winner = 'player';
    } else if (masterCoinsLeft > 0 && playerCoinsLeft === 0) {
      winner = 'master';
    }

    // Расчёт урона
    if (winner === 'player' && this.attack) {
      let damage = this.attack.system.damage;

      // Модификаторы типа атаки
      if (this.attack.system.damageType === 'slash') {
        // Рубящая: +2 урона за каждую оставшуюся монету игрока
        damage += playerCoinsLeft * 2;
      }

      // TODO: Применить урон цели (если есть)
      if (this.target) {
        await this.target.takeDamage(damage, this.attack.name);
      }

      ui.notifications.info(`Игрок побеждает! Урон: ${damage}`);
    } else if (winner === 'master') {
      ui.notifications.warn("Мастер побеждает в столкновении!");
    }

    // Выгорание от использованного рвения
    const orangeCoinsUsed = this.rounds.filter(r => r.drawnCoin === 'orange' && r.specialEffect).length;
    if (orangeCoinsUsed > 0) {
      await this.actor.addBurnout(orangeCoinsUsed, "Использование рвения в столкновении");
    }

    // Трата света
    const lightCost = this.attack?.system.calculatedCost || this.attack?.system.light || 0;
    const currentLight = this.actor.system.light.value;
    await this.actor.update({
      "system.light.value": Math.max(0, currentLight - lightCost)
    });
  }

  /**
   * Вспомогательные методы
   */
  async _promptForReason(title) {
    return new Promise((resolve) => {
      new Dialog({
        title: title,
        content: `<form>
          <div class="form-group">
            <label>Причина:</label>
            <input type="text" name="reason" autofocus />
          </div>
        </form>`,
        buttons: {
          add: {
            icon: '<i class="fas fa-plus"></i>',
            label: "Добавить",
            callback: (html) => resolve(html.find('[name="reason"]').val() || "Без описания")
          },
          cancel: {
            icon: '<i class="fas fa-times"></i>',
            label: "Отмена",
            callback: () => resolve(null)
          }
        },
        default: "add"
      }).render(true);
    });
  }

  _getTotalCoins() {
    let total = 0;
    for (let color in this.coinPool) {
      total += this.coinPool[color] || 0;
    }
    return total;
  }

  _getPlayerCoins() {
    return (this.coinPool.green || 0) + (this.coinPool.orange || 0);
  }

  _getMasterCoins() {
    return (this.coinPool.red || 0) + (this.coinPool.black || 0) + (this.coinPool.yellow || 0);
  }

  _getAttackCoinsString() {
    const coins = this.attack.system.coins;
    let parts = [];
    for (let color in coins) {
      if (coins[color] > 0) {
        const cfg = CONFIG.FIXERSLOSERS.coinColors[color];
        parts.push(`${coins[color]}x${cfg.emoji}`);
      }
    }
    return parts.join(', ');
  }

  _formatPoolString(pool) {
    let parts = [];
    for (let color in pool) {
      if (pool[color] > 0) {
        const cfg = CONFIG.FIXERSLOSERS.coinColors[color];
        parts.push(`${pool[color]}x${cfg.emoji}`);
      }
    }
    return parts.join(' ');
  }
}
