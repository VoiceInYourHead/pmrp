/**
 * Лист НПС для Fixers-Losers
 */
export class FixersLosersNPCSheet extends ActorSheet {

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ["fixers-losers", "sheet", "actor", "npc"],
      template: "systems/fixers-losers/templates/actor/npc-sheet.html",
      width: 600,
      height: 700,
      tabs: [{ navSelector: ".sheet-tabs", contentSelector: ".sheet-body", initial: "main" }]
    });
  }

  /** @override */
  getData() {
    const context = super.getData();
    const actorData = this.actor.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;
    context.items = actorData.items;
    context.attacks = actorData.items.filter(i => i.type === 'attack');
    context.equipment = actorData.items.filter(i => i.type === 'equipment');
    context.config = CONFIG.FIXERSLOSERS;

    // Визуализация здоровья
    context.healthPercentage = (context.system.health.value / context.system.health.max) * 100;

    context.healthStrips = [];
    for (let i = 0; i < context.system.health.strips; i++) {
      const stripMax = (i + 1) * context.system.health.perStrip;
      const stripMin = i * context.system.health.perStrip;
      const stripCurrent = Math.max(0, Math.min(context.system.health.perStrip,
                                     context.system.health.value - stripMin));

      context.healthStrips.push({
        index: i,
        max: context.system.health.perStrip,
        current: stripCurrent,
        percentage: (stripCurrent / context.system.health.perStrip) * 100,
        empty: stripCurrent === 0
      });
    }

    return context;
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    if (!this.isEditable) return;

    html.find('.resource-control').click(this._onResourceControl.bind(this));
    html.find('.item-create').click(this._onItemCreate.bind(this));
    html.find('.item-edit').click(this._onItemEdit.bind(this));
    html.find('.item-delete').click(this._onItemDelete.bind(this));
    html.find('.attack-roll').click(this._onAttackRoll.bind(this));
  }

  async _onResourceControl(event) {
    event.preventDefault();
    const button = event.currentTarget;
    const action = button.dataset.action;
    const resource = button.dataset.resource;
    const amount = parseInt(button.dataset.amount) || 1;

    const actor = this.actor;
    const system = actor.system;

    switch(resource) {
      case 'health':
        if (action === 'increase') {
          await actor.healDamage(amount);
        } else if (action === 'decrease') {
          await actor.takeDamage(amount);
        }
        break;

      case 'light':
        const newLight = action === 'increase'
          ? Math.min(system.light.max, system.light.value + amount)
          : Math.max(0, system.light.value - amount);
        await actor.update({ "system.light.value": newLight });
        break;

      case 'reactions':
        const newReactions = action === 'increase'
          ? system.reactions.value + amount
          : Math.max(0, system.reactions.value - amount);
        await actor.update({ "system.reactions.value": newReactions });
        break;
    }
  }

  async _onItemCreate(event) {
    event.preventDefault();
    const header = event.currentTarget;
    const type = header.dataset.type;

    const itemData = {
      name: `Новая ${type === 'attack' ? 'атака' : 'способность'}`,
      type: type,
      system: {}
    };

    return await Item.create(itemData, { parent: this.actor });
  }

  _onItemEdit(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));
    item.sheet.render(true);
  }

  async _onItemDelete(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));

    const confirmed = await Dialog.confirm({
      title: "Удалить предмет?",
      content: `<p>Удалить <strong>${item.name}</strong>?</p>`,
      yes: () => true,
      no: () => false
    });

    if (confirmed) {
      await item.delete();
      li.slideUp(200, () => this.render(false));
    }
  }

  _onAttackRoll(event) {
    event.preventDefault();
    const li = $(event.currentTarget).parents(".item");
    const item = this.actor.items.get(li.data("itemId"));

    if (item) {
      item.performAttack();
    }
  }
}
