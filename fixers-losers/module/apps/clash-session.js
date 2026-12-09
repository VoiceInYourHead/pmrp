/**
 * Сетевая сессия столкновения.
 *
 * Мастер создаёт сессию, выбирает игрока и НПС, игрок выбирает атаку
 * из своего листа персонажа, после чего запускается обычный ClashDialog,
 * состояние которого синхронизируется между всеми клиентами.
 */

import { ClashDialog } from "./clash-dialog.js";
import { SOCKET_NAMESPACE, emitSocketMessage } from "../socket.js";

// Сначала пытаемся взять V1 API, если его нет — берем глобальный Application
const ApplicationV1 = foundry.appv1?.api?.Application ?? globalThis.Application;
const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

/**
 * Снимок атаки, пригодный для передачи через сокет.
 * Не зависит от прав клиента на документ предмета.
 */
export function snapshotAttack(item) {
  if (!item) return null;

  const system = item.system ?? {};
  const coins = system.coins ?? {};

  return {
    id: item.id ?? null,
    name: item.name ?? "",
    img: item.img ?? "",
    system: {
      damage: Number(system.damage) || 0,
      damageType: system.damageType ?? "slash",
      calculatedCost: Number(system.calculatedCost ?? system.light ?? 0) || 0,
      light: Number(system.light ?? 0) || 0,
      description: typeof system.description === "string" ? system.description : "",
      coins: foundry.utils.deepClone(coins)
    }
  };
}

/**
 * Менеджер сессии столкновения (по одному состоянию на мир).
 */
export class ClashSession {

  /** @type {object|null} */
  static state = null;

  /** @type {ClashLobby|null} */
  static lobby = null;

  /** @type {ClashDialog|null} */
  static clash = null;

  static _socketBound = false;

  /* -------------------------------------------- */
  /*  Инициализация и вход из интерфейса          */
  /* -------------------------------------------- */

  static initialize() {
    if (this._socketBound) return;

    if (game.socket) {
      game.socket.on(SOCKET_NAMESPACE, (data, senderId) => {
        if (!data || typeof data !== "object") return;
        // Сервер передаёт реальный id отправителя вторым аргументом.
        this._onSocketMessage({ ...data, senderId: senderId ?? data.senderId });
      });
      this._socketBound = true;
    } else {
      console.warn("Fixers-Losers | game.socket недоступен, столкновение не будет синхронизироваться.");
    }

    if (game.fixerslosers) {
      game.fixerslosers.ClashSession = ClashSession;
      game.fixerslosers.ClashLobby = ClashLobby;
    }
  }

  /**
   * Нажатие на кнопку столкновения в панели управления сценой.
   */
  static handleToolClick() {
    // Идёт глобальное столкновение с листа: кнопка просто возвращает его окно
    if (game.fixerslosers?.ClashBroadcast?.reopenIfActive()) return;

    if (game.user.isGM) {
      if (this.state?.phase === "active" && this.clash) {
        this.clash.render(true);
        this.clash.bringToTop?.();
        return;
      }

      if (!this.state) this.createSession();
      else this.showLobby();
      return;
    }

    if (this.state) {
      this.showLobby();
      if (this.state.phase === "active") this.requestClashSync();
      return;
    }

    const sent = emitSocketMessage("session:request");
    if (sent) ui.notifications.info("Запрос на столкновение отправлен мастеру.");
    else ui.notifications.warn("Не удалось отправить запрос мастеру.");
  }

  /* -------------------------------------------- */
  /*  Управление сессией (мастер)                 */
  /* -------------------------------------------- */

  static createSession() {
    if (!game.user.isGM || this.state) return;

    const gm = game.users.activeGM ?? game.users.find((u) => u.isGM);

    this.state = {
      id: `clash-${foundry.utils.randomID(16)}`,
      gmId: gm?.id ?? game.user.id,
      phase: "setup",
      createdAt: Date.now(),
      startedAt: null,

      playerUserId: null,
      playerUserName: "",
      playerActorId: null,
      playerActorName: "",
      playerAttack: null,

      npcActorId: null,
      npcActorName: "",
      npcAttack: null
    };

    const sent = emitSocketMessage("session:open", { session: this._stateSnapshot() });
    if (!sent) {
      ui.notifications.warn("Сокеты недоступны: остальные участники не увидят столкновение. Проверьте \"socket\": true в system.json и перезапустите Foundry.");
    }
    this.showLobby();
  }

  static selectPlayerUser(userId) {
    if (!game.user.isGM || !this.state || this.state.phase === "active") return;

    if (!userId) {
      this.state.playerUserId = null;
      this.state.playerUserName = "";
      this.state.playerActorId = null;
      this.state.playerActorName = "";
      this.state.playerAttack = null;
      this._refreshPhase();
      this._broadcastState();
      return;
    }

    const user = game.users.get(userId);
    if (!user || user.isGM) return;

    const actor = this.getUserCharacter(user);

    this.state.playerUserId = user.id;
    this.state.playerUserName = user.name;
    this.state.playerActorId = actor?.id ?? null;
    this.state.playerActorName = actor?.name ?? "";
    this.state.playerAttack = null;

    this._refreshPhase();
    this._broadcastState();
  }

  static selectNpc(actorId) {
    if (!game.user.isGM || !this.state || this.state.phase === "active") return;

    if (!actorId) {
      this.state.npcActorId = null;
      this.state.npcActorName = "";
      this.state.npcAttack = null;
      this._refreshPhase();
      this._broadcastState();
      return;
    }

    const actor = game.actors.get(actorId);
    if (!actor || actor.type !== "npc") return;

    this.state.npcActorId = actor.id;
    this.state.npcActorName = actor.name;
    this.state.npcAttack = null;

    this._refreshPhase();
    this._broadcastState();
  }

  static selectNpcAttack(attackId) {
    if (!game.user.isGM || !this.state || this.state.phase === "active") return;

    const actor = game.actors.get(this.state.npcActorId);
    if (!actor) return;

    const attack = attackId ? actor.items.get(attackId) : null;
    if (attackId && (!attack || attack.type !== "attack")) return;

    this.state.npcAttack = attack ? snapshotAttack(attack) : null;
    this._refreshPhase();
    this._broadcastState();
  }

  static startClash() {
    if (!game.user.isGM || !this.state) return;

    const session = this.state;
    if (session.phase !== "ready" || !session.playerAttack || !session.npcAttack) {
      ui.notifications.warn("Сначала выберите игрока, НПС и обе атаки.");
      return;
    }

    const playerActor = game.actors.get(session.playerActorId);
    const npcActor = game.actors.get(session.npcActorId);

    if (!playerActor || !npcActor) {
      ui.notifications.warn("Не удалось найти персонажа или НПС.");
      return;
    }

    const lightCost = Number(session.playerAttack.system.calculatedCost ?? 0) || 0;
    const lightAvailable = Number(playerActor.system.light?.value ?? 0) || 0;
    if (lightAvailable < lightCost) {
      ui.notifications.warn(`Недостаточно света у ${playerActor.name}: требуется ${lightCost}, доступно ${lightAvailable}.`);
      return;
    }

    session.phase = "active";
    session.startedAt = Date.now();

    const stateSent = emitSocketMessage("session:update", { session: this._stateSnapshot() });

    this._createClash(playerActor, npcActor, session);
    this.closeLobby();

    const opened = emitSocketMessage("clash:open", {
      session: this._stateSnapshot(),
      playerActorName: playerActor.name,
      npcActorName: npcActor.name
    });

    if (!stateSent || !opened) {
      ui.notifications.warn("Не удалось синхронизировать столкновение с другими участниками. Проверьте сокеты системы.");
    }
  }

  static cancelSession() {
    if (!game.user.isGM || !this.state) return;

    emitSocketMessage("session:close", { sessionId: this.state.id });
    this._clearLocalSession();
  }

  /**
   * Закрытие окна столкновения мастером (без завершения).
   */
  static cancelClash(sessionId) {
    if (!game.user.isGM || !this.state || this.state.id !== sessionId) return;

    emitSocketMessage("clash:close", { sessionId });

    this.clash = null;
    game.fixerslosers.activeClash = null;

    if (this.state.phase === "active") {
      this.state.phase = "ready";
      emitSocketMessage("session:update", { session: this._stateSnapshot() });
    }
  }

  /**
   * Завершение столкновения (вызывается из ClashDialog после применения итогов).
   */
  static finishClash(sessionId) {
    if (!game.user.isGM || !this.state || this.state.id !== sessionId) return;

    emitSocketMessage("clash:finished", { sessionId });
    this._clearLocalSession();
  }

  /* -------------------------------------------- */
  /*  Действия игрока                             */
  /* -------------------------------------------- */

  static choosePlayerAttack(attackId) {
    if (!this.state || this.state.phase !== "setup") return;
    if (this.state.playerUserId !== game.user.id) return;

    const actor = game.actors.get(this.state.playerActorId);
    if (!actor || !actor.testUserPermission(game.user, "OWNER")) {
      ui.notifications.warn("У вас нет прав на выбранного персонажа.");
      return;
    }

    if (!attackId) {
      const sent = emitSocketMessage("session:chooseAttack", {
        sessionId: this.state.id,
        playerUserId: game.user.id,
        playerActorId: actor.id,
        attackId: null
      });
      if (!sent) ui.notifications.warn("Не удалось отправить выбор атаки мастеру.");
      return;
    }

    const attack = actor.items.get(attackId);
    if (!attack || attack.type !== "attack") return;

    const sent = emitSocketMessage("session:chooseAttack", {
      sessionId: this.state.id,
      playerUserId: game.user.id,
      playerActorId: actor.id,
      attackId: attack.id
    });
    if (!sent) ui.notifications.warn("Не удалось отправить выбор атаки мастеру.");
  }

  static requestClashSync() {
    if (!this.state) return;

    if (game.user.isGM) {
      if (this.clash) {
        this.clash.render(true);
        this.clash.bringToTop?.();
      }
      return;
    }

    const sent = emitSocketMessage("clash:sync-request", { sessionId: this.state.id });
    if (sent) ui.notifications.info("Запрос на синхронизацию окна столкновения отправлен мастеру.");
    else ui.notifications.warn("Не удалось отправить запрос мастеру.");
  }

  /* -------------------------------------------- */
  /*  Открытие окон                               */
  /* -------------------------------------------- */

  static showLobby() {
    if (!this.state) return null;

    if (!this.lobby) this.lobby = new ClashLobby();
    this.lobby.render(true);
    return this.lobby;
  }

  static closeLobby() {
    if (!this.lobby) return;
    if (this.lobby.rendered) this.lobby.close();
    this.lobby = null;
  }

  static _updateLobby() {
    if (this.lobby?.rendered) this.lobby.render(false);
  }

  static _createClash(playerActor, npcActor, session) {
    if (this.clash) {
      const old = this.clash;
      this.clash = null;
      old._suppressCloseBroadcast = true;
      old.close();
    }

    const dialog = new ClashDialog(playerActor, session.playerAttack, npcActor, {
      sessionId: session.id,
      opponentAttack: session.npcAttack,
      playerUserId: session.playerUserId
    });

    this.clash = dialog;
    game.fixerslosers.activeClash = dialog;
    dialog.render(true);
    return dialog;
  }

  static _clearLocalSession() {
    this.closeLobby();

    const clash = this.clash;
    this.clash = null;
    game.fixerslosers.activeClash = null;

    if (clash) {
      clash._suppressCloseBroadcast = true;
      try {
        clash.close();
      } catch (error) {
        console.error("Fixers-Losers | Не удалось закрыть окно столкновения:", error);
      }
    }

    this.state = null;
  }

  /* -------------------------------------------- */
  /*  Сокеты                                      */
  /* -------------------------------------------- */

  static _stateSnapshot() {
    return foundry.utils.deepClone(this.state);
  }

  static _broadcastState() {
    emitSocketMessage("session:update", { session: this._stateSnapshot() });
    this._updateLobby();
  }

  static _refreshPhase() {
    if (!this.state || this.state.phase === "active") return;

    const ready = !!this.state.playerActorId
      && !!this.state.playerAttack
      && !!this.state.npcActorId
      && !!this.state.npcAttack;

    this.state.phase = ready ? "ready" : "setup";
  }

  static _isFromGM(data) {
    return !!game.users.get(data.senderId)?.isGM;
  }

  static _onSocketMessage(data) {
    if (!data || typeof data !== "object" || !data.type) return;
    if (data.senderId === game.user.id) return;

    switch (data.type) {
      case "session:open": {
        if (!this._isFromGM(data) || !data.session) return;
        if (data.targetUserId && data.targetUserId !== game.user.id) return;

        // Новая сессия не должна оставлять открытым старое столкновение.
        if (this.clash) {
          const old = this.clash;
          this.clash = null;
          game.fixerslosers.activeClash = null;
          old._suppressCloseBroadcast = true;
          try {
            old.close();
          } catch (error) {
            console.error("Fixers-Losers | Не удалось закрыть старое окно столкновения:", error);
          }
        }

        this.state = data.session;
        this.showLobby();
        ui.notifications.info("Мастер начал столкновение.");
        break;
      }

      case "session:update":
        if (!this._isFromGM(data) || !data.session) return;
        if (!this.state || data.session.id !== this.state.id) return;
        this.state = data.session;
        this._updateLobby();
        break;

      case "session:close":
        if (!this._isFromGM(data)) return;
        if (data.sessionId && this.state?.id !== data.sessionId) return;
        this._clearLocalSession();
        ui.notifications.info("Столкновение отменено мастером.");
        break;

      case "session:request":
        if (!game.user.isGM) return;
        this._handleSessionRequest(data);
        break;

      case "session:chooseAttack":
        if (game.user.isGM) this._applyPlayerAttackChoice(data);
        break;

      case "clash:open":
        if (!this._isFromGM(data) || !data.session) return;
        if (data.targetUserId && data.targetUserId !== game.user.id) return;
        this._receiveClashOpen(data);
        break;

      case "clash:state":
        if (!this._isFromGM(data)) return;
        if (!this.clash || !this.state || data.sessionId !== this.state.id) return;
        this.clash._applyRemoteState(data.state);
        break;

      case "clash:finished":
        if (!this._isFromGM(data)) return;
        if (data.sessionId && this.state?.id !== data.sessionId) return;
        this._clearLocalSession();
        ui.notifications.info("Столкновение завершено.");
        break;

      case "clash:close":
        if (!this._isFromGM(data)) return;
        if (data.sessionId && this.state?.id !== data.sessionId) return;
        this._closeRemoteClash();
        break;

      case "clash:sync-request":
        if (game.user.isGM) this._handleSyncRequest(data);
        break;

      case "clash:action":
        if (game.user.isGM) this._handleClashAction(data);
        break;
    }
  }

  static _applyPlayerAttackChoice(data) {
    if (!game.user.isGM || !this.state || this.state.phase !== "setup") return;
    if (data.sessionId !== this.state.id) return;
    if (data.senderId !== data.playerUserId) return;
    if (data.playerUserId !== this.state.playerUserId) return;
    if (data.playerActorId !== this.state.playerActorId) return;

    const user = game.users.get(data.playerUserId);
    const actor = game.actors.get(data.playerActorId);

    if (!user || !actor || actor.type !== "character") return;
    if (!actor.testUserPermission(user, "OWNER")) return;

    let attack = null;
    if (data.attackId) {
      attack = actor.items.get(data.attackId);
      if (!attack || attack.type !== "attack") return;
    }

    this.state.playerAttack = attack ? snapshotAttack(attack) : null;
    this._refreshPhase();
    this._broadcastState();
  }

  static _handleClashAction(data) {
    if (!game.user.isGM || !this.clash || !this.state) return;
    if (data.sessionId !== this.state.id) return;
    if (!this.state.playerUserId || data.senderId !== this.state.playerUserId) return;

    this.clash.applyRemoteAction(data.action, data);
  }

  static _handleSessionRequest(data) {
    const requester = game.users.get(data.senderId)?.name ?? "Игрок";

    if (!this.state) {
      ui.notifications.info(`${requester} просит начать столкновение.`);
      return;
    }

    if (this.state.phase === "active" && this.clash) {
      emitSocketMessage("clash:open", {
        session: this._stateSnapshot(),
        playerActorName: this.state.playerActorName,
        npcActorName: this.state.npcActorName,
        state: this.clash._serializeState(),
        resync: true,
        targetUserId: data.senderId
      });
      ui.notifications.info(`${requester} переоткрывает окно столкновения.`);
      return;
    }

    emitSocketMessage("session:open", {
      session: this._stateSnapshot(),
      targetUserId: data.senderId
    });
    ui.notifications.info(`${requester} открывает окно столкновения.`);
  }

  static _handleSyncRequest(data) {
    if (!game.user.isGM || !this.clash || !this.state) return;
    if (data.sessionId !== this.state.id) return;

    emitSocketMessage("clash:open", {
      session: this._stateSnapshot(),
      playerActorName: this.state.playerActorName,
      npcActorName: this.state.npcActorName,
      state: this.clash._serializeState(),
      resync: true,
      targetUserId: data.senderId
    });
  }

  static _receiveClashOpen(data) {
    const session = data.session;
    if (!session) return;

    this.state = session;
    this.closeLobby();

    if (this.clash && this.state.id === session.id) {
      if (data.state) this.clash._applyRemoteState(data.state);
      this.clash.render(true);
      return;
    }

    const isGM = game.user.isGM;

    const playerActor = isGM
      ? (game.actors.get(session.playerActorId) ?? { name: session.playerActorName || "Игрок" })
      : { name: data.playerActorName || session.playerActorName || "Игрок" };

    const npcActor = isGM
      ? (game.actors.get(session.npcActorId) ?? { name: session.npcActorName || "НПС" })
      : { name: data.npcActorName || session.npcActorName || "НПС" };

    this._createClash(playerActor, npcActor, session);

    if (data.state) this.clash._applyRemoteState(data.state);
  }

  static _closeRemoteClash() {
    const clash = this.clash;
    this.clash = null;
    game.fixerslosers.activeClash = null;

    if (clash) {
      clash._suppressCloseBroadcast = true;
      try {
        clash.close();
      } catch (error) {
        console.error("Fixers-Losers | Не удалось закрыть окно столкновения:", error);
      }
    }

    if (this.state?.phase === "active") this.state.phase = "ready";
    this._updateLobby();
    ui.notifications.info("Мастер закрыл окно столкновения.");
  }

  /* -------------------------------------------- */
  /*  Вспомогательные методы                      */
  /* -------------------------------------------- */

  static getUserCharacter(user) {
    const assigned = user.character;
    if (assigned && assigned.type === "character") return assigned;

    return game.actors.find((actor) =>
      actor.type === "character" && actor.testUserPermission(user, "OWNER")
    ) ?? null;
  }

  static getPlayerChoices() {
    return game.users
      .filter((user) => !user.isGM)
      .map((user) => {
        const actor = this.getUserCharacter(user);
        return {
          id: user.id,
          name: user.name,
          active: !!user.active,
          actorId: actor?.id ?? "",
          actorName: actor?.name ?? ""
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  }

  static async confirm(content) {
    if (!DialogV1?.confirm) return true;

    try {
      return await DialogV1.confirm({
        title: "Столкновение",
        content: `<p>${content}</p>`,
        yes: () => true,
        no: () => false
      });
    } catch (error) {
      console.error("Fixers-Losers | Ошибка диалога подтверждения:", error);
      return true;
    }
  }
}

/**
 * Окно настройки столкновения. Открывается у всех участников сессии.
 */
export class ClashLobby extends ApplicationV1 {

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "fixers-losers-clash-lobby",
      classes: ["fixers-losers", "clash-lobby"],
      template: "systems/fixers-losers/templates/apps/clash-lobby.html",
      width: 560,
      height: "auto",
      title: "Столкновение",
      resizable: true
    });
  }

  /** @override */
  getData() {
    const session = ClashSession.state;
    const isGM = game.user.isGM;

    if (!session) {
      return {
        session: null,
        isGM,
        phaseLabel: "Нет активного столкновения"
      };
    }

    const isSelectedPlayer = session.playerUserId === game.user.id;
    const selectedUser = session.playerUserId ? game.users.get(session.playerUserId) : null;

    const playerChoices = isGM
      ? ClashSession.getPlayerChoices().map((choice) => ({
          ...choice,
          selected: choice.id === session.playerUserId
        }))
      : [];

    const npcChoices = isGM
      ? game.actors
          .filter((actor) => actor.type === "npc")
          .map((actor) => ({
            id: actor.id,
            name: actor.name,
            selected: actor.id === session.npcActorId
          }))
          .sort((a, b) => a.name.localeCompare(b.name, "ru"))
      : [];

    const npcActor = isGM && session.npcActorId ? game.actors.get(session.npcActorId) : null;
    const npcAttacks = npcActor
      ? npcActor.items
          .filter((item) => item.type === "attack")
          .map((item) => ({
            id: item.id,
            name: item.name,
            damage: item.system.damage,
            cost: item.system.calculatedCost ?? item.system.light ?? 0,
            selected: item.id === session.npcAttack?.id
          }))
      : [];

    const playerActor = isSelectedPlayer && session.playerActorId
      ? game.actors.get(session.playerActorId)
      : null;

    const playerAttacks = playerActor
      ? playerActor.items
          .filter((item) => item.type === "attack")
          .map((item) => ({
            id: item.id,
            name: item.name,
            damage: item.system.damage,
            cost: item.system.calculatedCost ?? item.system.light ?? 0,
            selected: item.id === session.playerAttack?.id
          }))
      : [];

    const phaseLabels = {
      setup: "Настройка",
      ready: "Готово",
      active: "Столкновение идёт"
    };

    return {
      session,
      isGM,
      isSelectedPlayer,
      playerChoices,
      npcChoices,
      npcAttacks,
      playerAttacks,
      playerOnline: !!selectedUser?.active,
      playerActorName: session.playerActorName || "",
      playerAttackName: session.playerAttack?.name || "",
      npcActorName: session.npcActorName || "",
      npcAttackName: session.npcAttack?.name || "",
      phaseLabel: phaseLabels[session.phase] ?? "Настройка",
      canStart: isGM && session.phase === "ready"
    };
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    html.find("form").on("submit", (event) => event.preventDefault());

    html.find(".clash-select-player").on("change", (event) => {
      ClashSession.selectPlayerUser(event.currentTarget.value);
    });

    html.find(".clash-select-npc").on("change", (event) => {
      ClashSession.selectNpc(event.currentTarget.value);
    });

    html.find(".clash-select-npc-attack").on("change", (event) => {
      ClashSession.selectNpcAttack(event.currentTarget.value);
    });

    html.find(".clash-select-player-attack").on("change", (event) => {
      ClashSession.choosePlayerAttack(event.currentTarget.value);
    });

    html.find(".clash-start").on("click", (event) => {
      event.preventDefault();
      ClashSession.startClash();
    });

    html.find(".clash-cancel").on("click", async (event) => {
      event.preventDefault();
      const confirmed = await ClashSession.confirm("Отменить текущее столкновение?");
      if (confirmed) ClashSession.cancelSession();
    });

    html.find(".clash-open-view").on("click", (event) => {
      event.preventDefault();
      ClashSession.requestClashSync();
    });
  }
}
