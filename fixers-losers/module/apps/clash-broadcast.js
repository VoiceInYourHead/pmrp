/**
 * Столкновение, запущенное кнопкой атаки на листе (персонажа или НПС).
 *
 * Перед открытием окна показывается выбор:
 *   - «Глобально» — окно столкновения открывается у ВСЕХ подключённых участников сессии:
 *       тот, кто нажал кнопку (ведущий), ведёт столкновение: тянет раунды, добавляет монеты,
 *       выбирает оппонента и урон при поражении, завершает столкновение;
 *       остальные видят окно в режиме просмотра и получают каждое изменение в реальном времени;
 *   - «Локально» — окно открывается только у самого нажавшего (обычное окно столкновения).
 *
 * Если у ведущего нет прав изменить здоровье оппонента (обычно игрок против НПС), урон по
 * оппоненту применяет активный мастер по запросу ведущего.
 */

import { SOCKET_NAMESPACE, emitSocketMessage } from "../socket.js";
import { ClashDialog } from "./clash-dialog.js";
import { snapshotAttack } from "./clash-session.js";

const DialogV1 = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

export class ClashBroadcast {

  /** Окно глобального столкновения на этом клиенте (ведущее или в режиме просмотра) */
  static current = null;

  /**
   * Известные этому клиенту активные глобальные столкновения: id -> { controllerUserId, targetUuid, targetName }.
   * Хранится независимо от окна, чтобы мастер мог применять урон, даже если закрыл своё окно.
   */
  static registry = new Map();

  static _bound = false;

  /* -------------------------------------------- */
  /*  Инициализация                               */
  /* -------------------------------------------- */

  static initialize() {
    if (this._bound) return;

    if (game.fixerslosers) game.fixerslosers.ClashBroadcast = ClashBroadcast;

    if (game.socket) {
      game.socket.on(SOCKET_NAMESPACE, (data, senderId) => {
        if (!data || typeof data !== "object" || typeof data.type !== "string") return;
        if (!data.type.startsWith("bcast:")) return;

        // Реальный id отправителя передаёт сервер вторым аргументом
        const sender = senderId ?? data.senderId;
        if (sender === game.user.id) return;
        this._onSocketMessage(data, sender);
      });
      this._bound = true;
    }

    // Если ведущий отключился, не оставляем «зависшее» столкновение
    Hooks.on("userConnected", (user, connected) => {
      if (connected) return;
      for (const [id, info] of [...this.registry]) {
        if (info.controllerUserId === user.id) this._closeRemote(id, "Ведущий столкновения отключился.");
      }
    });

    // Зашли в игру, пока идёт глобальное столкновение: просим ведущего показать окно и нам
    if (this._bound) emitSocketMessage("bcast:sync-request", {});
  }

  /* -------------------------------------------- */
  /*  Запуск                                      */
  /* -------------------------------------------- */

  /**
   * Выбор режима открытия окна столкновения.
   * @returns {Promise<"global"|"local"|null>}  null — игрок отменил
   */
  static chooseMode() {
    return new Promise((resolve) => {
      if (!DialogV1) {
        resolve("local");
        return;
      }

      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      new DialogV1({
        title: "Столкновение",
        content: `<p>Как открыть окно столкновения?</p>
          <p><strong>Глобально</strong> — окно откроется у всех участников сессии. Вы ведёте столкновение, остальные видят его в реальном времени.</p>
          <p><strong>Локально</strong> — окно откроется только у вас.</p>`,
        buttons: {
          global: {
            icon: '<i class="fas fa-globe"></i>',
            label: "Глобально",
            callback: () => done("global")
          },
          local: {
            icon: '<i class="fas fa-user"></i>',
            label: "Локально",
            callback: () => done("local")
          },
          cancel: {
            icon: '<i class="fas fa-times"></i>',
            label: "Отмена",
            callback: () => done(null)
          }
        },
        default: "global",
        close: () => done(null)
      }).render(true);
    });
  }

  /**
   * Открыть окно столкновения у ведущего и показать его всем остальным.
   * @param {Actor} actor         Атакующий
   * @param {Item} attack         Атака
   * @param {Actor|null} target   Заранее известный оппонент (необязательно)
   * @param {object} [extra]
   * @param {Function} [extra.prefill]  Вызывается с окном до его открытия и рассылки (атака оппонента, поддержка)
   * @param {Function} [extra.onClose]  Вызывается один раз при закрытии окна у ведущего
   */
  static start(actor, attack, target = null, { prefill = null, onClose = null } = {}) {
    if (this.current?.rendered) {
      this.current.bringToTop?.();
      ui.notifications.warn("Глобальное столкновение уже идёт. Завершите или закройте его, прежде чем начать новое.");
      return null;
    }

    const id = `bcast-${foundry.utils.randomID(16)}`;

    const dialog = new ClashDialog(actor, attack, target, {
      broadcastId: id,
      controllerUserId: game.user.id,
      controllerName: game.user.name,
      onClose
    });
    prefill?.(dialog);

    this.current = dialog;
    this.registry.set(id, {
      controllerUserId: game.user.id,
      targetUuid: dialog.target?.uuid ?? null,
      targetName: dialog.target?.name ?? ""
    });

    dialog.render(true);
    this._emitOpen(dialog);
    return dialog;
  }

  static _emitOpen(dialog, targetUserId = null) {
    const sent = emitSocketMessage("bcast:open", {
      id: dialog.broadcastId,
      controllerUserId: dialog.controllerUserId,
      controllerName: dialog.controllerName,
      actorName: dialog.actor?.name ?? "Игрок",
      attack: snapshotAttack(dialog.attack),
      state: dialog._serializeState(),
      targetUserId
    });

    if (!sent) ui.notifications.warn("Не удалось показать столкновение другим участникам. Проверьте сокеты системы.");
  }

  /* -------------------------------------------- */
  /*  Вызовы из окна столкновения                 */
  /* -------------------------------------------- */

  /** Окно закрыто. Если закрыл ведущий, окна остальных закрываются тоже. */
  static onDialogClosed(dialog) {
    if (this.current === dialog) this.current = null;
    if (!dialog.canControl || dialog._suppressCloseBroadcast) return;

    this.registry.delete(dialog.broadcastId);
    emitSocketMessage("bcast:close", { id: dialog.broadcastId });
  }

  /** Ведущий изменил состояние: обновляем реестр (оппонент) */
  static noteLocalState(dialog) {
    const info = this.registry.get(dialog.broadcastId);
    if (!info) return;
    info.targetUuid = dialog.target?.uuid ?? null;
    info.targetName = dialog.target?.name ?? "";
  }

  /**
   * Попросить активного мастера нанести урон оппоненту, которого ведущий не может изменить сам.
   */
  static requestDamage(dialog, actor, amount, reason) {
    if (!game.users.activeGM) {
      ui.notifications.warn(`Нет активного мастера: урон по ${actor.name} (${amount}) нужно применить вручную.`);
      return false;
    }

    const sent = emitSocketMessage("bcast:damage", {
      id: dialog.broadcastId,
      actorUuid: actor.uuid,
      amount,
      reason
    });

    if (!sent) ui.notifications.warn(`Не удалось передать мастеру урон по ${actor.name} (${amount}).`);
    return sent;
  }

  /**
   * Попросить активного мастера списать свет у оппонента, на которого у ведущего нет прав.
   */
  static requestLight(dialog, actor, amount) {
    if (!game.users.activeGM) {
      ui.notifications.warn(`Нет активного мастера: свет у ${actor.name} (−${amount}) нужно списать вручную.`);
      return false;
    }

    const sent = emitSocketMessage("bcast:light", {
      id: dialog.broadcastId,
      actorUuid: actor.uuid,
      amount
    });

    if (!sent) ui.notifications.warn(`Не удалось передать мастеру списание света у ${actor.name} (${amount}).`);
    return sent;
  }

  /**
   * Нажатие на кнопку столкновения в панели сцены: если уже идёт глобальное столкновение,
   * переоткрываем его окно (например, если оно было случайно закрыто).
   * @returns {boolean} true, если столкновение активно и запрос обработан
   */
  static reopenIfActive() {
    if (!this.registry.size) return false;

    const [id] = [...this.registry.keys()];
    if (this.current?.broadcastId === id) {
      this.current.render(true);
      this.current.bringToTop?.();
      return true;
    }

    emitSocketMessage("bcast:sync-request", { id });
    ui.notifications.info("Запрос на повторное открытие окна столкновения отправлен.");
    return true;
  }

  /* -------------------------------------------- */
  /*  Сокеты                                      */
  /* -------------------------------------------- */

  static _onSocketMessage(data, senderId) {
    switch (data.type) {
      case "bcast:open":
        this._receiveOpen(data, senderId);
        break;

      case "bcast:state": {
        const info = this.registry.get(data.id);
        if (!info || info.controllerUserId !== senderId) return;

        info.targetUuid = data.state?.targetUuid ?? null;
        info.targetName = data.state?.targetName ?? "";

        const dialog = this.current;
        if (dialog?.broadcastId === data.id && !dialog.canControl) dialog._applyRemoteState(data.state);
        break;
      }

      case "bcast:close": {
        const info = this.registry.get(data.id);
        if (!info || info.controllerUserId !== senderId) return;
        this._closeRemote(data.id);
        break;
      }

      case "bcast:sync-request": {
        const dialog = this.current;
        if (!dialog?.canControl) return;
        if (data.id && dialog.broadcastId !== data.id) return;
        this._emitOpen(dialog, senderId);
        break;
      }

      case "bcast:damage":
        this._handleDamageRequest(data, senderId);
        break;

      case "bcast:light":
        this._handleLightRequest(data, senderId);
        break;
    }
  }

  static _receiveOpen(data, senderId) {
    if (!data.id || data.controllerUserId !== senderId) return;
    if (data.targetUserId && data.targetUserId !== game.user.id) return;

    this.registry.set(data.id, {
      controllerUserId: senderId,
      targetUuid: data.state?.targetUuid ?? null,
      targetName: data.state?.targetName ?? ""
    });

    // Окно этого же столкновения уже есть — просто обновляем и показываем
    if (this.current?.broadcastId === data.id) {
      if (data.state) this.current._applyRemoteState(data.state);
      this.current.render(true);
      this.current.bringToTop?.();
      return;
    }

    // Другое глобальное окно столкновения закрываем без рассылки
    if (this.current) {
      const old = this.current;
      this.current = null;
      old._suppressCloseBroadcast = true;
      try {
        old.close();
      } catch (error) {
        console.error("Fixers-Losers | Не удалось закрыть старое окно столкновения:", error);
      }
    }

    const dialog = new ClashDialog({ name: data.actorName || "Игрок" }, data.attack, null, {
      broadcastId: data.id,
      controllerUserId: senderId,
      controllerName: data.controllerName || game.users.get(senderId)?.name || "Игрок"
    });

    if (data.state) dialog._applyRemoteState(data.state);

    this.current = dialog;
    dialog.render(true);
  }

  static _closeRemote(id, message = null) {
    this.registry.delete(id);

    const dialog = this.current;
    if (dialog?.broadcastId === id && !dialog.canControl) {
      this.current = null;
      dialog._suppressCloseBroadcast = true;
      try {
        dialog.close();
      } catch (error) {
        console.error("Fixers-Losers | Не удалось закрыть окно столкновения:", error);
      }
    }

    if (message) ui.notifications.info(message);
  }

  /**
   * Урон по оппоненту, которого ведущий не может изменить сам (нет прав): применяет активный мастер.
   * Проверяем, что запрос пришёл от ведущего этого столкновения и касается именно его оппонента.
   */
  static async _handleDamageRequest(data, senderId) {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

    const info = this.registry.get(data.id);
    if (!info || info.controllerUserId !== senderId) return;
    if (!data.actorUuid || data.actorUuid !== info.targetUuid) return;

    const amount = Math.floor(Number(data.amount) || 0);
    if (amount <= 0 || amount > 999) return;

    let actor = null;
    try {
      actor = await fromUuid(data.actorUuid);
    } catch (error) {
      actor = null;
    }

    // Запасной поиск среди токенов сцены (для токенов без связи с актёром)
    if (!actor) {
      actor = canvas?.scene?.tokens?.find((token) => token.actor?.uuid === data.actorUuid)?.actor ?? null;
    }

    if (!actor || typeof actor.takeDamage !== "function") return;

    await actor.takeDamage(amount, String(data.reason ?? "Столкновение").slice(0, 80));
  }

  /** Списание света по запросу ведущего (те же проверки, что и у урона) */
  static async _handleLightRequest(data, senderId) {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

    const info = this.registry.get(data.id);
    if (!info || info.controllerUserId !== senderId) return;
    if (!data.actorUuid || data.actorUuid !== info.targetUuid) return;

    const amount = Math.floor(Number(data.amount) || 0);
    if (amount <= 0 || amount > 99) return;

    let actor = null;
    try {
      actor = await fromUuid(data.actorUuid);
    } catch (error) {
      actor = null;
    }
    if (!actor) {
      actor = canvas?.scene?.tokens?.find((token) => token.actor?.uuid === data.actorUuid)?.actor ?? null;
    }
    if (!actor?.system?.light) return;

    const current = Number(actor.system.light.value) || 0;
    await actor.update({ "system.light.value": Math.max(0, current - amount) });
  }
}
