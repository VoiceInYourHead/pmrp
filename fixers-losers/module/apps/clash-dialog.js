import { emitSocketMessage } from "../socket.js";

/**
 * Экранирование пользовательского текста для HTML-сообщения в чат.
 */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  }[character]));
}

/**
 * Иконка монеты для HTML-сообщений (обёртка над CONFIG.FIXERSLOSERS.coinImg).
 */
function coinImg(color) {
  return CONFIG.FIXERSLOSERS.coinImg(color);
}

/**
 * Диалог для столкновений с раундовой системой и детальным логгированием
 */
export class ClashDialog extends Application {

  constructor(actor, attack, target = null, options = {}) {
    super(options);
    this.actor = actor;
    this.attack = attack;
    this.target = target;

    // Общий (сетевой) режим: окно открыто у всех участников сессии,
    // а ведёт столкновение мастер.
    this.sessionId = options.sessionId ?? null;
    this.shared = !!this.sessionId;
    this.opponentAttack = options.opponentAttack ?? null;
    this.playerUserId = options.playerUserId ?? null;

    // Режим «глобально»: столкновение запущено с листа и показано всем участникам сессии.
    // Его ведёт тот, кто нажал кнопку (controllerUserId), остальные видят окно в режиме просмотра.
    this.broadcastId = options.broadcastId ?? null;
    this.broadcast = !!this.broadcastId;
    this.controllerUserId = options.controllerUserId ?? null;
    this.controllerName = options.controllerName ?? "";

    if (this.broadcast) {
      this.canControl = game.user.id === this.controllerUserId;
      this.canAddCoins = this.canControl;
    } else {
      this.canControl = !this.shared || game.user.isGM;
      this.canAddCoins = !this.shared || game.user.isGM || game.user.id === this.playerUserId;
    }
    this._suppressCloseBroadcast = false;
    this._closeNotified = false;

    // Выбор оппонента и урон при поражении — только в окне с листа у того, кто его ведёт
    // (не в сетевом столкновении мастера и не у наблюдателей)
    this.lossDamage = 0;
    this.opponentKey = null;
    if (!this.shared && this.canControl) this._initOpponent();

    // Чья сторона атакующий: «player» (зелёные/оранжевые монеты) или «master» (красные/чёрные/жёлтые).
    // Определяет, кто наносит урон при победе и кто получает урон при поражении.
    this.attackerSide = options.attackerSide ?? this._detectAttackerSide();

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

    // Инициализация из атак обеих сторон
    for (const sourceAttack of [this.attack, this.opponentAttack]) {
      if (!sourceAttack?.system?.coins) continue;

      for (let color in sourceAttack.system.coins) {
        this.coinPool[color] = (this.coinPool[color] || 0) + (Number(sourceAttack.system.coins[color]) || 0);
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
        reason: this.opponentAttack ? `Атака игрока: ${this.attack.name}` : `Атака: ${this.attack.name}`,
        details: this._getAttackCoinsString(this.attack)
      });
    }

    if (this.opponentAttack) {
      this.history.push({
        color: 'mixed',
        reason: `Атака мастера: ${this.opponentAttack.name}`,
        details: this._getAttackCoinsString(this.opponentAttack)
      });
    }

    // Раунды
    this.rounds = [];
    this.currentRound = 0;
    this.clashComplete = false;

    this.limit = 12;
    // Сколько оранжевых монет участвовало в столкновении (из атак + добавленные вручную).
    // По итогам столкновения за каждую начисляется 1 выгорания — даже если монета осталась в мешке.
    this.orangeParticipated = this.coinPool.orange || 0;
    // Сколько рвения потеряно на вытянутых/разбитых оранжевых монетах (нужно для возврата при сбросе).
    this.zealLost = 0;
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
      opponentAttack: this.opponentAttack,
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
      canControl: this.canControl,
      canAddCoins: this.canAddCoins,
      isShared: this.shared,
      isBroadcast: this.broadcast,
      attackerSide: this.attackerSide,
      controllerName: this.controllerName,
      showOpponentPicker: !this.shared && this.canControl,
      opponentOptions: this._getOpponentOptions(),
      lossDamage: this.lossDamage,
      config: CONFIG.FIXERSLOSERS
    };
  }

  /* -------------------------------------------- */
  /*  Оппонент и урон при поражении                  */
  /* -------------------------------------------- */

  /**
   * Персонажи и НПС, присутствующие в текущей сцене (без самого атакующего).
   * Если цель передана извне и сцены в списке нет, она добавляется отдельной строкой.
   * @returns {{key:string,label:string,actor:Actor}[]}
   */
  _collectOpponents() {
    const list = [];
    const typeLabels = { character: "Персонаж", npc: "НПС" };

    for (const token of canvas?.scene?.tokens ?? []) {
      const actor = token.actor;
      if (!actor || !typeLabels[actor.type]) continue;
      if (actor.uuid === this.actor?.uuid) continue;

      list.push({ key: `token:${token.id}`, label: `${token.name} (${typeLabels[actor.type]})`, actor });
    }

    if (this.target && !list.some((option) => option.actor.uuid === this.target.uuid)) {
      list.push({
        key: `actor:${this.target.uuid}`,
        label: `${this.target.name} (${typeLabels[this.target.type] ?? this.target.type})`,
        actor: this.target
      });
    }

    return list;
  }

  /** Начальный выбор: переданная цель, иначе токен, на который указал игрок (цель по таргету) */
  _initOpponent() {
    const options = this._collectOpponents();
    const wanted = this.target ?? game.user?.targets?.first?.()?.actor ?? null;
    const chosen = wanted ? options.find((option) => option.actor.uuid === wanted.uuid) : null;

    this.opponentKey = chosen?.key ?? null;
    if (chosen) this.target = chosen.actor;
  }

  _getOpponentOptions() {
    return this._collectOpponents().map((option) => ({
      value: option.key,
      label: option.label,
      selected: option.key === this.opponentKey
    }));
  }

  /** Урон, который атакующий получит при поражении (целое, не меньше 0) */
  _getLossDamage() {
    return Math.max(0, Math.floor(Number(this.lossDamage) || 0));
  }

  _onOpponentChange(event) {
    const key = event.currentTarget.value;
    const option = this._collectOpponents().find((entry) => entry.key === key);

    this.opponentKey = option?.key ?? null;
    this.target = option?.actor ?? null;
    this.render(false);
    this._broadcastState();
  }

  /**
   * Сторона атакующего по умолчанию: НПС или атака только из красных/чёрных/жёлтых монет — это сторона мастера.
   * В сетевом столкновении мастера атакует игрок, поэтому там всегда «player».
   * @returns {"player"|"master"}
   */
  _detectAttackerSide() {
    if (this.shared) return 'player';
    if (this.actor?.type === 'npc') return 'master';

    const coins = this.attack?.system?.coins ?? {};
    const has = (colors) => colors.some((color) => (Number(coins[color]) || 0) > 0);
    if (has(['red', 'black', 'yellow']) && !has(['green', 'orange'])) return 'master';

    return 'player';
  }

  /**
   * Участник на стороне «игрока» (зелёные/оранжевые монеты): его рвение и выгорание
   * затрагивают оранжевые монеты. Если атакует мастер, это оппонент (цель).
   */
  _getPlayerSideActor() {
    const actor = this.attackerSide === 'master' ? this.target : this.actor;
    return typeof actor?.update === 'function' ? actor : null;
  }

  _onAttackerSideChange(event) {
    this.attackerSide = event.currentTarget.value === 'master' ? 'master' : 'player';
    this.render(false);
  }

  _onLossDamageChange(event) {
    this.lossDamage = Math.max(0, Math.floor(Number(event.currentTarget.value) || 0));
    this.render(false);
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    if (this.canAddCoins) {
      html.find('.add-coin').click(this._onAddCoin.bind(this));
      html.find('.remove-coin').click(this._onRemoveCoin.bind(this));
    }

    if (this.canControl) {
      html.find('.start-round').click(this._onStartRound.bind(this));
      html.find('.finalize-clash').click(this._onFinalizeClash.bind(this));
      html.find('.clear-pool').click(this._onClearPool.bind(this));

      if (!this.shared) {
        html.find('.clash-opponent').change(this._onOpponentChange.bind(this));
        html.find('.clash-attacker-side').change(this._onAttackerSideChange.bind(this));
        html.find('.clash-loss-damage').change(this._onLossDamageChange.bind(this));
      }
    } else {
      html.find('.close-clash').click((event) => {
        event.preventDefault();
        this.close();
      });
    }
  }

  /**
   * Добавить монету
   */
  async _onAddCoin(event) {
    event.preventDefault();
    if (!this.canAddCoins) return;

    const button = event.currentTarget;
    const color = button.dataset.color;
    const coinConfig = CONFIG.FIXERSLOSERS.coinColors[color];
    if (!coinConfig) return;

    const reason = await this._promptForReason(`Добавление ${coinConfig.label} монеты`);
    if (!reason) return;

    // Лимит мешка не запрещает добавление, а только предупреждает о переполнении
    const ignoresLimit = ['white', 'blue', 'lightblue'].includes(color);
    if (!ignoresLimit && this._getTotalCoins() >= this.limit) {
      ui.notifications.warn(`Мешок переполнен! Лимит монет: ${this.limit}. Монета всё равно добавляется.`);
    }

    // В общем режиме игрок только просит мастера добавить монету.
    if (this.shared && !game.user.isGM) {
      const sent = emitSocketMessage("clash:action", {
        sessionId: this.sessionId,
        action: "addCoin",
        color,
        reason
      });
      if (!sent) ui.notifications.warn("Не удалось отправить добавление монеты мастеру.");
      return;
    }

    this._applyAddCoin(color, reason);
  }

  /**
   * Применить добавление монеты (мастер или локальный режим).
   */
  async _applyAddCoin(color, reason) {
    if (!color || !CONFIG.FIXERSLOSERS.coinColors[color]) return;

    // Оранжевая монета подкреплена рвением: нельзя держать в мешке больше оранжевых монет,
    // чем у персонажа рвения. Само рвение тратится не здесь, а когда монета вытянута
    // или разбита, а выгорание начисляется по итогам столкновения.
    if (color === 'orange') {
      const zealActor = this._getPlayerSideActor();
      if (zealActor?.type === 'character') {
        const zealAvailable = Number(zealActor.system.zeal?.value) || 0;
        if ((this.coinPool.orange || 0) >= zealAvailable) {
          ui.notifications.warn("Недостаточно рвения для ещё одной оранжевой монеты!");
          return;
        }
      }
      this.orangeParticipated++;
    }

    this.coinPool[color] = (this.coinPool[color] || 0) + 1;
    this.history.push({
      color: color,
      reason: reason || "Без описания",
      timestamp: Date.now()
    });

    this.render(false);
    this._broadcastState();
  }

  /**
   * Удалить монету
   */
  _onRemoveCoin(event) {
    event.preventDefault();
    if (!this.canAddCoins) return;

    const button = event.currentTarget;
    const color = button.dataset.color;

    if (this.shared && !game.user.isGM) {
      const sent = emitSocketMessage("clash:action", {
        sessionId: this.sessionId,
        action: "removeCoin",
        color
      });
      if (!sent) ui.notifications.warn("Не удалось отправить удаление монеты мастеру.");
      return;
    }

    this._applyRemoveCoin(color);
  }

  /**
   * Применить удаление монеты (мастер или локальный режим).
   */
  _applyRemoveCoin(color) {
    if (!color || !CONFIG.FIXERSLOSERS.coinColors[color]) return;
    if ((this.coinPool[color] || 0) <= 0) return;

    this.coinPool[color]--;

    // Оранжевую монету убрали из мешка до использования: в столкновении она не участвует
    if (color === 'orange') this.orangeParticipated = Math.max(0, this.orangeParticipated - 1);

    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i].color === color && !this.history[i].isBase) {
        this.history.splice(i, 1);
        break;
      }
    }

    this.render(false);
    this._broadcastState();
  }

  /**
   * Применить действие, присланное игроком.
   */
  applyRemoteAction(action, data = {}) {
    if (!this.canControl) return;

    if (action === "addCoin") this._applyAddCoin(data.color, data.reason);
    else if (action === "removeCoin") this._applyRemoveCoin(data.color);
  }

  /**
   * Начать раунд столкновения
   */
  async _onStartRound(event) {
    event.preventDefault();
    if (!this.canControl) return;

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
      // Оранжевая — размен: ломается после победы в раунде, в котором была вытянута
      this.coinPool[drawnCoin]--;
      specialEffect = `${coinImg('orange')} Оранжевая монета разбита (размен)`;
    } else if (drawnCoin === 'blue') {
      // Синяя монета
      specialEffect = `${coinImg('blue')} Синяя монета активирована: добавляем 2 зелёных`;
      this.coinPool.green += 2;
      this.coinPool.blue--;
    } else if (drawnCoin === 'yellow') {
      // Жёлтая монета
      specialEffect = `${coinImg('yellow')} Жёлтая монета активирована: добавляем 2 красных`;
      this.coinPool.red += 2;
      this.coinPool.yellow--;
    } else if (drawnCoin === 'white') {
      // Белая монета
      specialEffect = `${coinImg('white')} Белая монета активирована: сброс всех монет кроме базовых`;
      this._resetToBase();
    } else if (drawnCoin === 'lightblue') {
      // Голубая монета
      specialEffect = `${coinImg('lightblue')} Голубая монета активирована: столкновение завершается, урон делится`;
      this.clashComplete = true;
    }

    // Рвение: оранжевая монета, вытянутая или разбитая в этом раунде, стоит 1 рвения
    // и снижает лимит рвения на столько же. Такая монета может быть только одна
    // (вытянутая или разбитая противником), поэтому ничего не считается дважды.
    const zealActor = this._getPlayerSideActor();
    const zealToLose = zealActor?.type === 'character'
      ? (drawnCoin === 'orange' ? 1 : 0) + (removedCoin?.color === 'orange' ? 1 : 0)
      : 0;
    this.zealLost += zealToLose;
    if (zealToLose > 0) this._zealActor = zealActor;

    // Записываем раунд
    const roundData = {
      number: this.currentRound,
      drawnCoin: drawnCoin,
      drawnCoinEmoji: colorConfig.emoji,
      drawnCoinLabel: colorConfig.label,
      roundWinner: roundWinner,
      removedCoin: removedCoin,
      specialEffect: specialEffect,
      zealLost: zealToLose,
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
      // Монет в пуле не осталось — ничья, все участники получают 2 урона (применяется при завершении)
      this.clashComplete = true;
      roundData.result = "Ничья (все получают 2 урона)";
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
    this._broadcastState();

    // Уведомление
    if (this.clashComplete) {
      ui.notifications.info(`Столкновение завершено! Результат: ${roundData.result}`);
    }

    // Расход рвения применяем в самом конце, после того как состояние раунда уже записано и разослано
    if (zealToLose > 0) {
      await zealActor.breakZealCoin(zealToLose);
    }
  }

  /**
   * Завершить столкновение и отправить в чат
   */
  async _onFinalizeClash(event) {
    event.preventDefault();
    if (!this.canControl) return;

    const chatContent = await this._generateChatMessage();

    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      content: chatContent,
      type: CONST.CHAT_MESSAGE_TYPES.OTHER
    });

    // Надписи над токенами участников: какие атаки были использованы
    if (this.attack?.name) CONFIG.FIXERSLOSERS.announceUse?.(this.actor, this.attack.name);
    if (this.opponentAttack?.name) CONFIG.FIXERSLOSERS.announceUse?.(this.target, this.opponentAttack.name);

    // Применяем последствия
    await this._applyClashResults();

    // В общем режиме мастер завершает столкновение для всех клиентов
    const session = game.fixerslosers?.ClashSession;
    if (this.shared && session?.finishClash) {
      session.finishClash(this.sessionId);
    }

    this.close();
  }

  /**
   * Очистить мешок
   */
  async _onClearPool(event) {
    event.preventDefault();
    if (!this.canControl) return;

    // Сброс отменяет столкновение: возвращаем рвение, потерянное на оранжевых монетах
    const zealActor = this._zealActor ?? this._getPlayerSideActor();
    if (this.zealLost > 0 && typeof zealActor?.restoreZealCoin === 'function') {
      await zealActor.restoreZealCoin(this.zealLost);
    }
    this._zealActor = null;
    this.zealLost = 0;
    this.orangeParticipated = 0;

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
    this._broadcastState();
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
    const ico = (key) => CONFIG.FIXERSLOSERS.uiIcon(key);
    let html = `<div class="fixers-losers-chat clash-result">`;
    html += `<h3>${ico('clash')} Столкновение</h3>`;

    // Участники
    html += `<p><strong>Атакующий:</strong> ${escapeHtml(this.actor.name)}</p>`;
    if (this.attack) {
      const playerAttackLabel = this.opponentAttack ? "Атака игрока" : "Атака";
      const playerDamageType = CONFIG.FIXERSLOSERS.damageTypes[this.attack.system.damageType] ?? this.attack.system.damageType ?? "";
      html += `<p><strong>${playerAttackLabel}:</strong> ${escapeHtml(this.attack.name)}</p>`;
      html += `<p><strong>Урон:</strong> ${this.attack.system.damage} (${escapeHtml(playerDamageType)})</p>`;
    }
    if (this.opponentAttack) {
      const masterDamageType = CONFIG.FIXERSLOSERS.damageTypes[this.opponentAttack.system.damageType] ?? this.opponentAttack.system.damageType ?? "";
      html += `<p><strong>Атака мастера:</strong> ${escapeHtml(this.opponentAttack.name)}</p>`;
      html += `<p><strong>Урон мастера:</strong> ${this.opponentAttack.system.damage} (${escapeHtml(masterDamageType)})</p>`;
    }
    if (this.target) {
      html += `<p><strong>Цель:</strong> ${escapeHtml(this.target.name)}</p>`;
    }
    if (!this.shared && this._getLossDamage() > 0) {
      html += `<p><strong>Урон при поражении (${escapeHtml(this.actor.name)}):</strong> ${this._getLossDamage()}</p>`;
    }

    // Начальный состав
    html += `<div class="initial-pool">`;
    html += `<h4>${ico('box')} Начальный состав мешка:</h4>`;
    html += `<ul>`;
    for (let item of this.history) {
      if (item.color === 'mixed') {
        html += `<li><strong>${escapeHtml(item.reason)}</strong>`;
        if (item.details) html += `: ${item.details}`;
        html += `</li>`;
      } else {
        const colorConfig = CONFIG.FIXERSLOSERS.coinColors[item.color];
        const label = colorConfig?.label ?? item.color;
        html += `<li>${coinImg(item.color)} ${label}: <em>${escapeHtml(item.reason)}</em></li>`;
      }
    }
    html += `</ul>`;
    html += `</div>`;

    // Раунды
    if (this.rounds.length > 0) {
      html += `<div class="clash-rounds">`;
      html += `<h4>${ico('dice')} Раунды столкновения:</h4>`;

      for (let round of this.rounds) {
        html += `<div class="round">`;
        html += `<h5>${ico('attack')} Раунд ${round.number}</h5>`;
        html += `<p><strong>Вытянута:</strong> ${coinImg(round.drawnCoin)} ${round.drawnCoinLabel}</p>`;

        if (round.roundWinner) {
          html += `<p><strong>Победитель раунда:</strong> ${round.roundWinner === 'player' ? `${coinImg('green')} Игрок` : `${coinImg('red')} Мастер`}</p>`;
        }

        if (round.removedCoin) {
          html += `<p><strong>Разбито:</strong> ${coinImg(round.removedCoin.color)} ${round.removedCoin.label}</p>`;
        }

        if (round.zealLost) {
          html += `<p><strong>Рвение:</strong> −${round.zealLost} (лимит рвения снижен на ${round.zealLost})</p>`;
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

    // Итоги по оранжевым монетам: потерянное рвение и начисленное выгорание
    if (this._getPlayerSideActor()?.type === 'character' && this.rounds.length > 0
        && (this.zealLost > 0 || this.orangeParticipated > 0)) {
      html += `<div class="orange-summary">`;
      html += `<h4>${coinImg('orange')} Рвение и выгорание:</h4>`;
      html += `<ul>`;
      if (this.zealLost > 0) {
        html += `<li>Рвение: −${this.zealLost}, лимит рвения снижен на ${this.zealLost}</li>`;
      }
      if (this.orangeParticipated > 0) {
        html += `<li>Выгорание: +${this.orangeParticipated} (по 1 за каждую оранжевую монету, участвовавшую в столкновении)</li>`;
      }
      html += `</ul>`;
      html += `</div>`;
    }

    html += `</div>`;

    return html;
  }

  /**
   * Применить результаты столкновения
   */
  async _applyClashResults() {
    if (this.shared && !game.user.isGM) return;
    if (this.rounds.length === 0) return;

    // Выгорание: 1 за каждую оранжевую монету, участвовавшую в столкновении,
    // независимо от того, осталась ли монета в мешке или нет.
    const burnoutActor = this._getPlayerSideActor();
    if (this.orangeParticipated > 0 && burnoutActor?.type === 'character') {
      await burnoutActor.addBurnout(
        this.orangeParticipated,
        `Оранжевые монеты в столкновении: ${this.orangeParticipated}`
      );
    }

    if (!this.clashComplete) return;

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

    // Расчёт урона: победа стороны атакующего бьёт цель, победа противника — атакующего
    if (winner && winner === this.attackerSide && this.attack) {
      let damage = this.attack.system.damage;

      if (this.target) {
        await this._dealDamage(this.target, damage, this.attack.name);
      }

      ui.notifications.info(`Атакующий побеждает! Урон: ${damage}`);
    } else if (winner && winner !== this.attackerSide) {
      // Поражение атакующего: он получает урон, указанный в окне столкновения
      const lossDamage = this._getLossDamage();
      if (lossDamage > 0 && typeof this.actor?.takeDamage === 'function') {
        await this.actor.takeDamage(lossDamage, this.opponentAttack?.name ?? "Поражение в столкновении");
        ui.notifications.warn(`Побеждает оппонент! ${this.actor.name} получает урона: ${lossDamage}`);
      } else {
        ui.notifications.warn("Мастер побеждает в столкновении!");
      }
    } else if (playerCoinsLeft === 0 && masterCoinsLeft === 0) {
      // Ничья: монет в пуле не осталось, все участники получают 2 урона
      for (const participant of [this.actor, this.target]) {
        await this._dealDamage(participant, 2, "Ничья в столкновении");
      }

      ui.notifications.info("Ничья! Все участники получают 2 урона.");
    }

    // Трата света
    const lightCost = this.attack?.system.calculatedCost || this.attack?.system.light || 0;
    const currentLight = this.actor.system.light.value;
    await this.actor.update({
      "system.light.value": Math.max(0, currentLight - lightCost)
    });
  }

  /**
   * Синхронизация состояния между клиентами.
   */
  _broadcastState() {
    // Глобальное столкновение с листа: состояние рассылает тот, кто его ведёт
    if (this.broadcast) {
      if (!this.canControl) return;
      game.fixerslosers?.ClashBroadcast?.noteLocalState(this);
      emitSocketMessage("bcast:state", {
        id: this.broadcastId,
        state: this._serializeState()
      });
      return;
    }

    if (!this.shared || !game.user.isGM) return;

    emitSocketMessage("clash:state", {
      sessionId: this.sessionId,
      state: this._serializeState()
    });
  }

  _serializeState() {
    return {
      coinPool: { ...this.coinPool },
      history: foundry.utils.deepClone(this.history),
      rounds: foundry.utils.deepClone(this.rounds),
      currentRound: this.currentRound,
      clashComplete: this.clashComplete,
      targetUuid: this.target?.uuid ?? null,
      targetName: this.target?.name ?? ""
    };
  }

  _applyRemoteState(state) {
    if (!state) return;

    if (state.coinPool) this.coinPool = { ...this.coinPool, ...state.coinPool };
    if (Array.isArray(state.history)) this.history = state.history;
    if (Array.isArray(state.rounds)) this.rounds = state.rounds;
    this.currentRound = Number(state.currentRound) || 0;
    this.clashComplete = !!state.clashComplete;

    // Наблюдатель глобального столкновения видит оппонента только по имени
    if (this.broadcast && !this.canControl && "targetName" in state) {
      this.target = state.targetName ? { name: state.targetName } : null;
    }

    if (this.rendered) this.render(false);
  }

  /** @override */
  close(options) {
    if (this.shared && game.user.isGM && !this._suppressCloseBroadcast) {
      game.fixerslosers?.ClashSession?.cancelClash?.(this.sessionId);
    }

    // Глобальное столкновение: если закрыл ведущий, окна остальных закрываются тоже
    if (this.broadcast && !this._closeNotified) {
      this._closeNotified = true;
      game.fixerslosers?.ClashBroadcast?.onDialogClosed(this);
    }

    return super.close(options);
  }

  /**
   * Нанести урон участнику столкновения. Если у текущего пользователя нет прав изменить его здоровье
   * (например, игрок против НПС в глобальном столкновении), урон применяет активный мастер.
   */
  async _dealDamage(actor, amount, reason) {
    if (!actor || !(amount > 0)) return;

    if (typeof actor.takeDamage === 'function' && (actor.isOwner || !this.broadcast)) {
      await actor.takeDamage(amount, reason);
      return;
    }

    if (this.broadcast && actor.uuid) {
      game.fixerslosers?.ClashBroadcast?.requestDamage(this, actor, amount, reason);
    }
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

  _getAttackCoinsString(attack = this.attack) {
    const coins = attack?.system?.coins;
    if (!coins) return "";

    let parts = [];
    for (let color in coins) {
      if (coins[color] > 0) {
        parts.push(`${Number(coins[color])}x${coinImg(color)}`);
      }
    }
    return parts.join(', ');
  }

  _formatPoolString(pool) {
    let parts = [];
    for (let color in pool) {
      if (pool[color] > 0) {
        parts.push(`${Number(pool[color])}x${coinImg(color)}`);
      }
    }
    return parts.join(' ');
  }
}
