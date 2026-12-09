/**
 * Диалог для работы с пуллом монет (проверки и столкновения)
 */
export class CoinPoolDialog extends Application {

  constructor(actor, options = {}) {
    super(options);
    this.actor = actor;
    this.type = options.type || 'check'; // 'check' или 'clash'
    this.attack = options.attack || null;
    this.target = options.target || null;

    // Состояние мешка монет
    this.coinPool = {
      green: 1,    // Базовая зелёная
      red: 1,      // Базовая красная
      orange: 0,
      black: 0,
      white: 0,
      yellow: 0,
      blue: 0,
      lightblue: 0
    };

    // История добавлений
    this.history = [
      { color: 'green', reason: 'Базовая монета игрока' },
      { color: 'red', reason: 'Базовая монета мастера' }
    ];

    // Лимит монет
    this.limit = this.type === 'clash' ? 12 : 9;

    // Результаты вытягивания
    this.drawResults = [];
  }

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "coin-pool-dialog"],
      template: "systems/fixers-losers/templates/apps/coin-pool-dialog.html",
      width: 650,
      height: "auto",
      title: "Мешок монет",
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
      type: this.type,
      coinPool: this.coinPool,
      history: this.history,
      limit: this.limit,
      totalCoins: totalCoins,
      playerCoins: playerCoins,
      masterCoins: masterCoins,
      overLimit: totalCoins > this.limit,
      canDraw: totalCoins > 0,
      drawResults: this.drawResults,
      config: CONFIG.FIXERSLOSERS
    };
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    html.find('.add-coin').click(this._onAddCoin.bind(this));
    html.find('.remove-coin').click(this._onRemoveCoin.bind(this));
    html.find('.draw-coin').click(this._onDrawCoin.bind(this));
    html.find('.clear-pool').click(this._onClearPool.bind(this));
    html.find('.finalize-check').click(this._onFinalizeCheck.bind(this));
    html.find('.history-item-remove').click(this._onRemoveHistoryItem.bind(this));
  }

  /**
   * Добавить монету с причиной
   */
  async _onAddCoin(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const color = button.dataset.color;

    // Запрашиваем причину
    const reason = await this._promptForReason(`Добавление ${CONFIG.FIXERSLOSERS.coinColors[color].label} монеты`);
    if (!reason) return;

    // Проверка лимита
    const totalCoins = this._getTotalCoins();
    const colorConfig = CONFIG.FIXERSLOSERS.coinColors[color];

    // Лимит не запрещает добавление, а только предупреждает о переполнении мешка
    // Белая монета игнорирует лимит
    const ignoresLimit = ['white'].includes(color);

    if (totalCoins >= this.limit && !ignoresLimit) {
      ui.notifications.warn(`Мешок переполнен! Лимит монет: ${this.limit}. Монета всё равно добавляется.`);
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

      // Удаляем последнюю запись этого цвета из истории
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
   * Вытянуть монету
   */
  async _onDrawCoin(event) {
    event.preventDefault();

    const totalCoins = this._getTotalCoins();
    if (totalCoins === 0) {
      ui.notifications.warn("В мешке нет монет!");
      return;
    }

    // Создаём массив всех монет
    const allCoins = [];
    for (let color in this.coinPool) {
      for (let i = 0; i < this.coinPool[color]; i++) {
        allCoins.push(color);
      }
    }

    // Вытягиваем случайную
    const drawnCoin = allCoins[Math.floor(Math.random() * allCoins.length)];
    const colorConfig = CONFIG.FIXERSLOSERS.coinColors[drawnCoin];

    // Результат
    this.drawResults.push({
      color: drawnCoin,
      emoji: colorConfig.emoji,
      label: colorConfig.label,
      owner: colorConfig.owner
    });

    // Удаляем вытянутую монету
    this.coinPool[drawnCoin]--;

    // Оранжевая монета: персонаж преуспел, но не без жертв — −1 рвение и −1 к лимиту рвения.
    // (Выгорание за оранжевые монеты начисляется только по итогам столкновения.)
    if (drawnCoin === 'orange') {
      const lost = await this.actor.breakZealCoin(1);
      this.drawResults[this.drawResults.length - 1].zealLost = !!lost;
    }

    ui.notifications.info(`Вытянута ${colorConfig.label} монета!`);

    this.render(false);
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

    this.drawResults = [];

    this.render(false);
  }

  /**
   * Завершить проверку и отправить в чат
   */
  async _onFinalizeCheck(event) {
    event.preventDefault();

    const chatContent = await this._generateChatMessage();

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent,
      type: CONST.CHAT_MESSAGE_TYPES.OTHER
    });

    CONFIG.FIXERSLOSERS.announce?.(this.actor, this.type === 'check' ? "Проверка" : "Столкновение");

    this.close();
  }

  /**
   * Удалить запись из истории
   */
  _onRemoveHistoryItem(event) {
    event.preventDefault();
    const index = parseInt(event.currentTarget.dataset.index);

    const item = this.history[index];
    if (item && !item.isBase) {
      this.coinPool[item.color]--;
      this.history.splice(index, 1);
      this.render(false);
    }
  }

  /**
   * Генерация сообщения для чата
   */
  async _generateChatMessage() {
    const ico = (k) => CONFIG.FIXERSLOSERS.uiIcon(k);
    let html = `<div class="fixers-losers-chat coin-pool-result">`;
    html += `<h3>${ico(this.type === 'check' ? 'dice' : 'clash')} ${this.type === 'check' ? 'Проверка' : 'Столкновение'}</h3>`;

    // Персонаж
    html += `<div class="fixers-losers-coin-draw-results">`;
    html += `<p><strong>Персонаж:</strong> ${this.actor.name}</p>`;

    // Состав мешка
    html += `<div class="fixers-losers-coin-draw-results">`;
    html += `<h4>${ico('box')} Состав мешка:</h4>`;
    html += `<ul class="coin-list">`;

    for (let color in this.coinPool) {
      const count = this.coinPool[color];
      if (count > 0) {
        const colorConfig = CONFIG.FIXERSLOSERS.coinColors[color];
        html += `<li>${CONFIG.FIXERSLOSERS.coinImg(color)} ${colorConfig.label}: ${count}</li>`;
      }
    }

    html += `</ul>`;
    html += `<p><strong>Всего монет:</strong> ${this._getTotalCoins()} / ${this.limit}</p>`;
    html += `</div>`;

    // История добавлений
    html += `<div class="fixers-losers-coin-draw-results">`;
    html += `<h4>${ico('history')} История добавлений:</h4>`;
    html += `<ul>`;

    for (let item of this.history) {
      const colorConfig = CONFIG.FIXERSLOSERS.coinColors[item.color];
      html += `<li>${CONFIG.FIXERSLOSERS.coinImg(item.color)} <strong>${colorConfig.label}</strong>: <em>${item.reason}</em></li>`;
    }

    html += `</ul>`;
    html += `</div>`;

    // Результаты вытягивания
    if (this.drawResults.length > 0) {
      html += `<div class="fixers-losers-coin-draw-results">`;
      html += `<h4>${ico('dice')} Результаты вытягивания:</h4>`;
      html += `<ul>`;

      for (let i = 0; i < this.drawResults.length; i++) {
        const result = this.drawResults[i];
        html += `<li><strong>Попытка ${i + 1}:</strong> ${CONFIG.FIXERSLOSERS.coinImg(result.color)} ${result.label}`;

        if (result.owner === 'player') {
          if (result.color === 'orange') {
            html += ` - <span class="success">Успех, но не без жертв!</span>`;
            if (result.zealLost) html += ` <em>(−1 рвение, лимит рвения снижен на 1)</em>`;
          } else {
            html += ` - <span class="success">Успех игрока!</span>`;
          }
        } else if (result.owner === 'master') {
          html += ` - <span class="failure">Провал!</span>`;
        }

        html += `</li>`;
      }

      html += `</ul>`;
      html += `</div>`;
    }

    html += `</div>`;

    return html;
  }

  /**
   * Запрос причины добавления монеты
   */
  async _promptForReason(title) {
    return new Promise((resolve) => {
      new Dialog({
        title: title,
        content: `
          <form>
            <div class="form-group">
              <label>Причина добавления:</label>
              <input type="text" name="reason" placeholder="Например: Использует нож для перерезания верёвки" autofocus />
            </div>
          </form>
        `,
        buttons: {
          add: {
            icon: '<i class="fas fa-plus"></i>',
            label: "Добавить",
            callback: (html) => {
              const reason = html.find('[name="reason"]').val();
              resolve(reason || "Без описания");
            }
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

  /**
   * Получить общее количество монет
   */
  _getTotalCoins() {
    let total = 0;
    for (let color in this.coinPool) {
      total += this.coinPool[color] || 0;
    }
    return total;
  }

  /**
   * Получить количество монет игрока
   */
  _getPlayerCoins() {
    return (this.coinPool.green || 0) + (this.coinPool.orange || 0);
  }

  /**
   * Получить количество монет мастера
   */
  _getMasterCoins() {
    return (this.coinPool.red || 0) + (this.coinPool.black || 0) + (this.coinPool.yellow || 0);
  }
}
