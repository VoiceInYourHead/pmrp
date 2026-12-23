import { emitSocketMessage } from "../socket.js";
import {
  BONUS_LIMIT, baseEntries, attackEntries, reconcileEntries, removeOneEntry,
  bonusCount, buildCoinView, promptAddCoin, createEntry, defaultSide
} from "./coin-boxes.js";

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
    // Вызывается один раз при закрытии окна (завершение, отмена или просто закрытие): например, чтобы убрать стрелку действия на токене
    this._onCloseCallback = typeof options.onClose === "function" ? options.onClose : null;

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
      { color: 'green', reason: 'Базовая монета игрока', isBase: true },
      { color: 'red', reason: 'Базовая монета мастера', isBase: true }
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

    // Записи по каждой монете (для боксов с иконками и подсказок): базовые + монеты обеих атак
    const otherSide = this.attackerSide === 'master' ? 'player' : 'master';
    this.coinEntries = [
      ...baseEntries(),
      ...attackEntries(this.attack, this.attackerSide, "self"),
      ...attackEntries(this.opponentAttack, otherSide, "opponent")
    ];
    // Максимум бонусных монет от одной стороны
    this.bonusLimit = BONUS_LIMIT.clash;

    // Поддержка (необязательна): персонаж/НПС и его атака для каждой стороны.
    // Монеты атаки поддержки в мешок не попадают — важен только её урон (при голубой монете).
    this.support = {
      self: { key: null, actor: null, attack: null },
      opponent: { key: null, actor: null, attack: null }
    };
    // Итог столкновения ("player" | "master" | "draw") и финальный урон, который вводится вручную
    this.clashResult = null;
    this.finalDamage = null;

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
      opponentAttackOptions: this._getOpponentAttackOptions(),
      showOpponentAttackPicker: !this.shared && this.canControl && !!this.target,
      opponentAttackLocked: this.currentRound > 0,
      opponentAttackName: this.opponentAttack?.name ?? this._remoteOpponentAttackName ?? "",
      supportPickers: this.canControl && !this.clashComplete ? this._getSupportPickers() : [],
      supportSummary: this._getSupportSummary(),
      finalDamage: this.finalDamage ?? "",
      finalDamageSet: this.finalDamage !== null,
      coinBoxes: buildCoinView(this.coinEntries, { isClash: true, bonusLimit: this.bonusLimit }),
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

  /** Актёр стороны: атакующий и цель относятся к сторонам по выбранной стороне атакующего */
  _getSideActor(side) {
    return side === this.attackerSide ? this.actor : this.target;
  }

  /** Атака, которую использует сторона (у оппонента — выбранная атака оппонента) */
  _getSideAttack(side) {
    return side === this.attackerSide ? this.attack : this.opponentAttack;
  }

  /** Урон атаки стороны; если атака не выбрана, берётся число из поля «Урон без выбранной атаки» */
  _sideAttackDamage(side) {
    const attack = this._getSideAttack(side);
    if (!attack) return this._getLossDamage();
    return Math.max(0, Math.floor(Number(attack.system?.damage) || 0));
  }

  /** Вклад жёлтой/синей монет: действуют, пока монета есть в мешке (на начало раунда) */
  _damageModifiers(pool) {
    return { yellow: (pool?.yellow || 0) > 0, blue: (pool?.blue || 0) > 0 };
  }

  /**
   * Урон, который получает игрок: +2 пока в мешке есть жёлтая монета,
   * затем на 50% меньше (с округлением вниз), пока в мешке есть синяя.
   */
  _playerReceivedDamage(base, mods) {
    if (!(base > 0)) return 0;
    let value = base + (mods.yellow ? 2 : 0);
    if (mods.blue) value = Math.floor(value * 0.5);
    return Math.max(0, value);
  }

  _modifiersNote(mods) {
    const parts = [];
    if (mods.yellow) parts.push("жёлтая монета: +2");
    if (mods.blue) parts.push("синяя монета: −50%");
    return parts.length ? ` (${parts.join(", ")})` : "";
  }

  /**
   * Урон за раунд. Наносится только когда вытянута зелёная, оранжевая, красная или чёрная монета.
   * Побеждает сторона монеты: её атака бьёт противника. Оранжевая — размен: игрок ещё получает 50% урона атаки оппонента.
   * Жёлтая, синяя, голубая и белая монеты урона в раунде не наносят.
   */
  _computeRoundDamages(drawnCoin, roundWinner, poolBefore) {
    if (!['green', 'orange', 'red', 'black'].includes(drawnCoin)) return [];

    const mods = this._damageModifiers(poolBefore);
    const note = this._modifiersNote(mods);
    const result = [];

    if (roundWinner === 'player') {
      const dealt = this._sideAttackDamage('player');
      if (dealt > 0) result.push({ side: 'master', amount: dealt, reason: `Раунд ${this.currentRound}: ${this._getSideAttack('player')?.name ?? "атака игрока"}` });

      if (drawnCoin === 'orange') {
        const received = this._playerReceivedDamage(Math.floor(this._sideAttackDamage('master') * 0.5), mods);
        if (received > 0) result.push({ side: 'player', amount: received, reason: `Раунд ${this.currentRound}: размен (оранжевая монета)`, note });
      }
    } else if (roundWinner === 'master') {
      const received = this._playerReceivedDamage(this._sideAttackDamage('master'), mods);
      if (received > 0) result.push({ side: 'player', amount: received, reason: `Раунд ${this.currentRound}: ${this._getSideAttack('master')?.name ?? "атака мастера"}`, note });
    }

    return result;
  }

  _damageText(damages) {
    return damages
      .map((entry) => {
        const actor = this._getSideActor(entry.side);
        const name = actor?.name ?? (entry.side === 'player' ? "Игрок" : "Мастер");
        // Выдохшийся персонаж (выгорание выше максимума) получает урон ×2: так же, как в actor.takeDamage
        const multiplier = actor?.damageTakenMultiplier ?? 1;
        const total = entry.amount * multiplier;
        const burnoutNote = multiplier > 1 ? ` (${entry.amount} ×${multiplier} из-за выгорания)` : "";
        return `${name} получает ${total} урона${entry.note ?? ""}${burnoutNote}`;
      })
      .join("; ");
  }

  async _applyRoundDamages(damages) {
    for (const entry of damages) {
      await this._dealDamage(this._getSideActor(entry.side), entry.amount, entry.reason);
    }
  }

  /** Сторона, которой принадлежит поддержка */
  _supportForSide(side) {
    return side === this.attackerSide ? this.support.self : this.support.opponent;
  }

  _collectSupportCandidates() {
    const main = new Set([this.actor?.uuid, this.target?.uuid].filter(Boolean));
    return this._collectOpponents().filter((option) => !main.has(option.actor.uuid));
  }

  _getSupportPickers() {
    const candidates = this._collectSupportCandidates();
    const view = (which, title) => {
      const slot = this.support[which];
      const attacks = slot.actor?.items?.filter?.((item) => item.type === "attack") ?? [];
      return {
        which,
        title,
        options: candidates.map((option) => ({ value: option.key, label: option.label, selected: option.key === slot.key })),
        attackOptions: attacks.map((item) => ({
          value: item.id,
          label: `${item.name} (${item.system?.damage ?? 0} урона)`,
          selected: slot.attack?.id === item.id
        })),
        hasActor: !!slot.actor
      };
    };
    return [
      view('self', `Поддержка: ${this.actor?.name ?? "атакующий"}`),
      view('opponent', `Поддержка: ${this.target?.name ?? "цель"}`)
    ];
  }

  /** Краткая сводка о выбранной поддержке (видна и наблюдателям) */
  _getSupportSummary() {
    const source = this.canControl ? {
      self: this._supportBrief(this.support.self),
      opponent: this._supportBrief(this.support.opponent)
    } : (this._remoteSupport ?? {});
    const rows = [];
    if (source.self) rows.push({ title: `Поддержка: ${this.actor?.name ?? "атакующий"}`, text: source.self });
    if (source.opponent) rows.push({ title: `Поддержка: ${this.target?.name ?? "цель"}`, text: source.opponent });
    return rows;
  }

  _supportBrief(slot) {
    if (!slot?.actor) return "";
    return slot.attack ? `${slot.actor.name} — ${slot.attack.name} (${slot.attack.system?.damage ?? 0} урона)` : `${slot.actor.name} — атака не выбрана`;
  }

  _onSupportChange(event) {
    const which = event.currentTarget.dataset.support;
    if (!this.support[which]) return;
    const option = this._collectSupportCandidates().find((entry) => entry.key === event.currentTarget.value);
    this.support[which] = { key: option?.key ?? null, actor: option?.actor ?? null, attack: null };
    this.render(false);
    this._broadcastState();
  }

  _onSupportAttackChange(event) {
    const which = event.currentTarget.dataset.support;
    const slot = this.support[which];
    if (!slot) return;
    slot.attack = slot.actor?.items?.get?.(event.currentTarget.value) ?? null;
    this.render(false);
    this._broadcastState();
  }

  _onFinalDamageChange(event) {
    const raw = String(event.currentTarget.value ?? "").trim();
    const number = Number(raw);
    this.finalDamage = raw === "" || !Number.isFinite(number) ? null : Math.max(0, Math.floor(number));
    this.render(false);
    this._broadcastState();
  }

  /** Предупреждение о переполнении мешка бонусными монетами одной из сторон */
  _warnBonusOverflow(side, count) {
    const title = side === 'master' ? 'Мастер' : 'Игрок';
    ui.notifications.warn(`Мешок переполнен! У стороны «${title}» бонусных монет: ${count} (лимит ${this.bonusLimit}). Монета всё равно добавляется.`);
  }

  /** Атаки, которые есть у выбранного оппонента */
  _getOpponentAttackOptions() {
    const items = this.target?.items;
    if (!items || typeof items.filter !== "function") return [];

    return items
      .filter((item) => item.type === "attack")
      .map((item) => ({
        value: item.id,
        label: `${item.name} (${item.system?.damage ?? 0} урона)`,
        selected: this.opponentAttack?.id === item.id
      }));
  }

  /**
   * Выбрать (или сбросить) атаку оппонента. Её монеты заменяют монеты прежней атаки оппонента.
   * После начала раундов менять атаку нельзя.
   */
  _setOpponentAttack(attack) {
    if (this.currentRound > 0) return false;

    // Убираем монеты прежней атаки оппонента
    for (const entry of this.coinEntries.filter((e) => e.source === "opponent")) {
      this.coinPool[entry.color] = Math.max(0, (this.coinPool[entry.color] || 0) - 1);
      if (entry.color === 'orange') this.orangeParticipated = Math.max(0, this.orangeParticipated - 1);
    }
    this.coinEntries = this.coinEntries.filter((entry) => entry.source !== "opponent");
    this.history = this.history.filter((item) => !item.isOpponentAttack);

    this.opponentAttack = attack ?? null;

    if (attack) {
      const side = this.attackerSide === 'master' ? 'player' : 'master';
      const added = attackEntries(attack, side, "opponent");
      for (const entry of added) {
        this.coinPool[entry.color] = (this.coinPool[entry.color] || 0) + 1;
        if (entry.color === 'orange') this.orangeParticipated++;
      }
      this.coinEntries.push(...added);
      this.history.push({
        color: 'mixed',
        reason: `Атака мастера: ${attack.name}`,
        details: this._getAttackCoinsString(attack),
        isOpponentAttack: true
      });
    }

    return true;
  }

  _onOpponentAttackChange(event) {
    const id = event.currentTarget.value;
    const attack = id ? (this.target?.items?.get?.(id) ?? null) : null;

    if (!this._setOpponentAttack(attack)) {
      ui.notifications.warn("Атаку оппонента нельзя менять после начала раундов.");
    }
    this.render(false);
    this._broadcastState();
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
    // Атаки прежнего оппонента к новому не относятся
    this._setOpponentAttack(null);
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
        html.find('.clash-opponent-attack').change(this._onOpponentAttackChange.bind(this));
        html.find('.clash-attacker-side').change(this._onAttackerSideChange.bind(this));
        html.find('.clash-loss-damage').change(this._onLossDamageChange.bind(this));
      }
      html.find('.clash-support').change(this._onSupportChange.bind(this));
      html.find('.clash-support-attack').change(this._onSupportAttackChange.bind(this));
      html.find('.clash-final-damage').change(this._onFinalDamageChange.bind(this));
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

    // Спрашиваем: бонус или монета атаки, чья сторона (для нейтральных цветов) и причина
    const answer = await promptAddCoin({
      title: `Добавление ${coinConfig.label} монеты`,
      color,
      isClash: true
    });
    if (!answer) return;
    const { kind, side, reason } = answer;

    // Лимит бонусных монет не запрещает добавление, а только предупреждает о переполнении
    if (kind === "bonus" && bonusCount(this.coinEntries, side) >= this.bonusLimit) {
      this._warnBonusOverflow(side, bonusCount(this.coinEntries, side) + 1);
    }

    // В общем режиме игрок только просит мастера добавить монету.
    if (this.shared && !game.user.isGM) {
      const sent = emitSocketMessage("clash:action", {
        sessionId: this.sessionId,
        action: "addCoin",
        color,
        reason,
        kind,
        side
      });
      if (!sent) ui.notifications.warn("Не удалось отправить добавление монеты мастеру.");
      return;
    }

    this._applyAddCoin(color, reason, kind, side, { notify: false });
  }

  /**
   * Применить добавление монеты (мастер или локальный режим).
   */
  async _applyAddCoin(color, reason, kind = 'bonus', side = null, { notify = false } = {}) {
    if (!color || !CONFIG.FIXERSLOSERS.coinColors[color]) return;

    const entryKind = kind === 'attack' ? 'attack' : 'bonus';
    const entrySide = defaultSide(color) ?? (side === 'master' ? 'master' : 'player');

    // Монеты сверх лимита добавляются; мастера предупреждаем, если запрос пришёл от игрока
    if (notify && entryKind === 'bonus' && bonusCount(this.coinEntries, entrySide) >= this.bonusLimit) {
      this._warnBonusOverflow(entrySide, bonusCount(this.coinEntries, entrySide) + 1);
    }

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

    const entry = createEntry(
      color,
      entryKind,
      entrySide,
      entryKind === 'attack' ? "Монета атаки" : (reason || "Без описания")
    );
    this.coinEntries.push(entry);

    this.coinPool[color] = (this.coinPool[color] || 0) + 1;
    this.history.push({
      color: color,
      reason: entry.reason,
      kind: entryKind,
      side: entrySide,
      entryId: entry.id,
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

    // Убираем запись о монете (бонусные — первыми) и связанную строку истории
    const removed = removeOneEntry(this.coinEntries, color);
    let historyIndex = removed ? this.history.findLastIndex((item) => item.entryId === removed.id) : -1;
    if (historyIndex < 0) {
      historyIndex = this.history.findLastIndex((item) => item.color === color && !item.isBase);
    }
    if (historyIndex >= 0) this.history.splice(historyIndex, 1);

    this.render(false);
    this._broadcastState();
  }

  /**
   * Применить действие, присланное игроком.
   */
  applyRemoteAction(action, data = {}) {
    if (!this.canControl) return;

    if (action === "addCoin") this._applyAddCoin(data.color, data.reason, data.kind, data.side, { notify: true });
    else if (action === "removeCoin") this._applyRemoveCoin(data.color);
  }

  /**
   * Начать раунд столкновения
   */
  async _onStartRound(event) {
    event.preventDefault();
    if (!this.canControl) return;

    this._autoRounds = 0;
    await this._runRound();
  }

  /** Один раунд: вытянуть монету, применить эффекты и урон. После голубой монеты сразу запускается следующий. */
  async _runRound() {
    const totalCoins = this._getTotalCoins();
    if (totalCoins === 0) {
      ui.notifications.warn("В мешке нет монет!");
      return;
    }

    this.currentRound++;

    // Состав мешка на начало раунда: от него зависят жёлтая и синяя монеты (модификаторы урона)
    const poolBefore = { ...this.coinPool };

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
    // Вторая разбитая монета: выдохшийся игрок (выгорание выше максимума) теряет сразу две
    let extraRemovedCoin = null;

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
      if (removedCoin && this._getPlayerSideActor()?.isBurnedOut) {
        console.log("Игрок выдохся (выгорание выше максимума) - убираем вторую монету игрока");
        extraRemovedCoin = this._removeOpponentCoin(['green', 'orange']);
      }
    } else if (isYellowCoin) {
      console.log("Жёлтая монета - не разбиваем монеты игрока");
    }

    if (removedCoin) {
      console.log("Удалена монета:", removedCoin.color, removedCoin.emoji);
    }
    if (extraRemovedCoin) {
      console.log("Удалена вторая монета (выгорание):", extraRemovedCoin.color, extraRemovedCoin.emoji);
    }
    console.log("Мешок после удаления:", JSON.stringify(this.coinPool));

    // Урон раунда (до специальных монет: берётся состав мешка на начало раунда)
    const damages = this._computeRoundDamages(drawnCoin, roundWinner, poolBefore);
    let autoNext = false;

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
      // Голубая монета: атака поддержки бьёт противника, монета убирается, начинается новый раунд.
      // Монеты других она не удаляет, а столкновение не завершает.
      const blueEntries = this.coinEntries.filter((entry) => entry.color === 'lightblue');
      const blueEntry = blueEntries[Math.floor(Math.random() * blueEntries.length)] ?? null;
      const supportSide = blueEntry?.side === 'master' ? 'master' : 'player';
      const victimSide = supportSide === 'player' ? 'master' : 'player';
      const support = this._supportForSide(supportSide);

      this.coinPool.lightblue--;
      if (blueEntry) this.coinEntries.splice(this.coinEntries.indexOf(blueEntry), 1);

      const baseDamage = support?.attack ? Math.max(0, Math.floor(Number(support.attack.system?.damage) || 0)) : 0;
      const supportMods = this._damageModifiers(poolBefore);
      const supportAmount = victimSide === 'player' ? this._playerReceivedDamage(baseDamage, supportMods) : baseDamage;
      if (supportAmount > 0) {
        damages.push({
          side: victimSide,
          amount: supportAmount,
          reason: `Раунд ${this.currentRound}: поддержка (${support.actor?.name ?? ""}) — ${support.attack?.name ?? ""}`,
          note: victimSide === 'player' ? this._modifiersNote(supportMods) : ""
        });
      }

      specialEffect = `${coinImg('lightblue')} Голубая монета: ` + (support?.attack
        ? `${support.actor?.name ?? "поддержка"} атакует («${support.attack.name}»), урон: ${supportAmount}`
        : `атака поддержки не выбрана, урона нет`) + `. Монета убрана, начинается новый раунд`;
      autoNext = true;
    }

    // Приводим записи монет в соответствие с пулом: вытянутая и разбитые монеты исчезают,
    // а монеты от эффектов (синяя, жёлтая) появляются в боксах с пометкой причины.
    const effectHints = { blue: "Эффект синей монеты", yellow: "Эффект жёлтой монеты" };
    reconcileEntries(this.coinEntries, this.coinPool, effectHints[drawnCoin] ?? "Эффект монеты");

    // Рвение: оранжевая монета, вытянутая или разбитая в этом раунде, стоит 1 рвения
    // и снижает лимит рвения на столько же. Каждая монета считается один раз: вытянутая оранжевая
    // и разбитые противником (одна или две, если игрок выдохся) складываются.
    const zealActor = this._getPlayerSideActor();
    const zealToLose = zealActor?.type === 'character'
      ? (drawnCoin === 'orange' ? 1 : 0)
        + (removedCoin?.color === 'orange' ? 1 : 0)
        + (extraRemovedCoin?.color === 'orange' ? 1 : 0)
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
      extraRemovedCoin: extraRemovedCoin,
      specialEffect: specialEffect,
      zealLost: zealToLose,
      damages: damages.map((entry) => ({ ...entry })),
      damageText: this._damageText(damages),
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
      this.clashResult = 'draw';
      roundData.result = "Ничья (финальный урон получают обе стороны)";
    } else if (playerCoinsLeft === 0) {
      this.clashComplete = true;
      this.clashResult = 'master';
      roundData.result = "Мастер побеждает";
    } else if (masterCoinsLeft === 0 || masterOnlyYellow) {
      this.clashComplete = true;
      this.clashResult = 'player';
      roundData.result = "Игрок побеждает";
      if (masterOnlyYellow) {
        roundData.result += " (у мастера остались только жёлтые монеты)";
      }
    }

    // Урон финального раунда автоматически не наносится: его учитывают в поле «Финальный урон»
    if (this.clashComplete) {
      damages.length = 0;
      roundData.damages = [];
      roundData.damageText = "в финальном раунде не наносится автоматически — укажите «Финальный урон»";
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

    // Урон за раунд
    if (damages.length) await this._applyRoundDamages(damages);

    // После голубой монеты сразу начинается новый раунд
    if (autoNext && !this.clashComplete && (this._autoRounds ?? 0) < 20) {
      this._autoRounds = (this._autoRounds ?? 0) + 1;
      await this._runRound();
    }
  }

  /**
   * Завершить столкновение и отправить в чат
   */
  async _onFinalizeClash(event) {
    event.preventDefault();
    if (!this.canControl) return;

    if (this.finalDamage === null) {
      ui.notifications.warn("Укажите финальный урон столкновения.");
      return;
    }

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
    this.coinEntries = baseEntries();
    this.clashResult = null;
    this.finalDamage = null;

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
    for (const row of this._getSupportSummary()) {
      html += `<p><strong>${escapeHtml(row.title)}:</strong> ${escapeHtml(row.text)}</p>`;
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

        if (round.extraRemovedCoin) {
          html += `<p><strong>Разбито (выгорание выше максимума):</strong> ${coinImg(round.extraRemovedCoin.color)} ${round.extraRemovedCoin.label}</p>`;
        }

        if (round.zealLost) {
          html += `<p><strong>Рвение:</strong> −${round.zealLost} (лимит рвения снижен на ${round.zealLost})</p>`;
        }

        if (round.damageText) {
          html += `<p><strong>Урон:</strong> ${escapeHtml(round.damageText)}</p>`;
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

    // Финальный урон
    if (this.clashComplete && this.finalDamage !== null) {
      const who = this.clashResult === 'draw'
        ? [this.actor?.name, this.target?.name].filter(Boolean).join(" и ")
        : (this._getSideActor(this.clashResult === 'player' ? 'master' : 'player')?.name ?? "проигравшая сторона");
      html += `<p><strong>Финальный урон:</strong> ${this.finalDamage} — ${escapeHtml(who)}</p>`;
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

    // Урон наносился по раундам. В конце — финальный урон, введённый вручную:
    // его получает проигравшая сторона, а при ничьей — обе стороны.
    const finalDamage = Math.max(0, Math.floor(Number(this.finalDamage) || 0));
    if (finalDamage > 0 && this.clashResult) {
      const losers = this.clashResult === 'draw' ? ['player', 'master'] : [this.clashResult === 'player' ? 'master' : 'player'];
      for (const side of losers) {
        await this._dealDamage(this._getSideActor(side), finalDamage, "Финальный урон столкновения");
      }
      ui.notifications.info(`Финальный урон столкновения: ${finalDamage}`);
    }

    // Трата света: нападающий платит полную цену атаки, обороняющийся — на 1 меньше, чем платил бы при атаке.
    // Если света не хватает, его становится 0 (столкновение не блокируется).
    await this._spendLight(this.actor, this._lightCost(this.actor, this.attack, "attacker"));
    if (this.target && this.opponentAttack) {
      await this._spendLight(this.target, this._lightCost(this.target, this.opponentAttack, "defender"));
    }
  }

  /**
   * Цена атаки в свете для участника. Если атакует НПС, цена на 2 меньше;
   * обороняющийся платит на 1 меньше, чем заплатил бы, если бы атаковал сам.
   * @param {Actor} actor
   * @param {Item|null} attack
   * @param {"attacker"|"defender"} role
   */
  _lightCost(actor, attack, role) {
    if (!attack) return 0;
    let cost = Number(attack.system?.calculatedCost || attack.system?.light || 0) || 0;
    if (role === "defender") cost -= 1;
    return Math.max(0, Math.floor(cost));
  }

  /**
   * Списать свет. Если у ведущего нет прав на актёра (например, игрок против НПС в глобальном
   * столкновении), свет списывает активный мастер по запросу.
   */
  async _spendLight(actor, amount) {
    if (!actor || !(amount > 0) || typeof actor.update !== "function") return;

    if (actor.isOwner || !this.broadcast) {
      const current = Number(actor.system?.light?.value) || 0;
      await actor.update({ "system.light.value": Math.max(0, current - amount) });
      return;
    }

    if (this.broadcast && actor.uuid) {
      game.fixerslosers?.ClashBroadcast?.requestLight(this, actor, amount);
    }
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
      coinEntries: foundry.utils.deepClone(this.coinEntries),
      opponentAttackName: this.opponentAttack?.name ?? "",
      finalDamage: this.finalDamage,
      clashResult: this.clashResult,
      support: { self: this._supportBrief(this.support.self), opponent: this._supportBrief(this.support.opponent) },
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
    if (Array.isArray(state.coinEntries)) this.coinEntries = state.coinEntries;
    else reconcileEntries(this.coinEntries, this.coinPool);
    if ("opponentAttackName" in state) this._remoteOpponentAttackName = state.opponentAttackName || "";
    if ("finalDamage" in state) this.finalDamage = state.finalDamage ?? null;
    if ("clashResult" in state) this.clashResult = state.clashResult ?? null;
    if (state.support) this._remoteSupport = state.support;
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
    if (this._onCloseCallback) {
      const callback = this._onCloseCallback;
      this._onCloseCallback = null;
      try {
        callback(this);
      } catch (error) {
        console.error("Fixers-Losers | Ошибка обработчика закрытия столкновения:", error);
      }
    }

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
