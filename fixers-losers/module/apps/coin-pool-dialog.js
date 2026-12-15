/**
 * Диалог для работы с пуллом монет (проверки и столкновения)
 */
import {
  BONUS_LIMIT, baseEntries, reconcileEntries, removeOneEntry, bonusCount,
  buildCoinView, promptAddCoin, createEntry
} from "./coin-boxes.js";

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

    // Записи по каждой монете (для боксов с иконками) и история добавлений
    this.coinEntries = baseEntries();
    this.history = this.coinEntries.map((entry) => ({
      color: entry.color,
      reason: entry.reason,
      isBase: true,
      entryId: entry.id
    }));

    // Максимум бонусных монет от одной стороны: 6 в столкновении, 4 в обычной проверке
    this.bonusLimit = this.type === 'clash' ? BONUS_LIMIT.clash : BONUS_LIMIT.check;

    // Прежний общий лимит мешка (используется только в тексте сообщения)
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
      overLimit: false,
      coinBoxes: buildCoinView(this.coinEntries, { isClash: this.type === 'clash', bonusLimit: this.bonusLimit }),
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

    // Спрашиваем причину (в столкновении ещё и «бонус или монета атаки», для нейтральных цветов — сторону)
    const answer = await promptAddCoin({
      title: `Добавление ${CONFIG.FIXERSLOSERS.coinColors[color].label} монеты`,
      color,
      isClash: this.type === 'clash'
    });
    if (!answer) return;
    const { kind, side, reason } = answer;

    // Лимит бонусных монет не запрещает добавление, а только предупреждает о переполнении мешка
    if (kind === 'bonus' && bonusCount(this.coinEntries, side) >= this.bonusLimit) {
      const title = side === 'master' ? 'Мастер' : 'Игрок';
      ui.notifications.warn(`Мешок переполнен! У стороны «${title}» бонусных монет: ${bonusCount(this.coinEntries, side) + 1} (лимит ${this.bonusLimit}). Монета всё равно добавляется.`);
    }

    const entry = createEntry(color, kind === 'attack' ? 'attack' : 'bonus', side, reason);
    this.coinEntries.push(entry);

    this.coinPool[color] = (this.coinPool[color] || 0) + 1;
    this.history.push({
      color: color,
      reason: reason,
      kind: entry.kind,
      side: entry.side,
      entryId: entry.id,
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

      // Убираем запись о монете (бонусные — первыми) и связанную строку истории
      const removed = removeOneEntry(this.coinEntries, color);
      let historyIndex = removed ? this.history.findLastIndex((item) => item.entryId === removed.id) : -1;
      if (historyIndex < 0) {
        historyIndex = this.history.findLastIndex((item) => item.color === color && !item.isBase);
      }
      if (historyIndex >= 0) this.history.splice(historyIndex, 1);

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
    reconcileEntries(this.coinEntries, this.coinPool);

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

    this.coinEntries = baseEntries();
    this.history = this.coinEntries.map((entry) => ({
      color: entry.color,
      reason: entry.reason,
      isBase: true,
      entryId: entry.id
    }));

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

      // Убираем именно ту монету, которой соответствует строка истории
      const entryIndex = this.coinEntries.findIndex((entry) => entry.id === item.entryId);
      if (entryIndex >= 0) this.coinEntries.splice(entryIndex, 1);
      else removeOneEntry(this.coinEntries, item.color);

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
    html += `<p><strong>Всего монет:</strong> ${this._getTotalCoins()}</p>`;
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
