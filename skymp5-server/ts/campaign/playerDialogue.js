'use strict';

const { randomBytes } = require('node:crypto');
const TYPE = 'boyhouse.playerDialogue';

function canPresentTurn(turn, release) {
  return (turn.responseInfo === undefined || release.sharedDialogueVersion === 1) &&
    (!turn.continuation || release.linkedDialogueVersion === 1);
}

// A normal, accepted player activation mints the conversation. The socket can
// choose an offered INFO and finish reading its original reply. The server retains
// the original response path, phase identity and one-use native completion.
class PlayerDialogue {
  constructor(projection, authority, adapter, now = () => performance.now()) {
    this.projection = projection;
    this.authority = authority;
    this.adapter = adapter;
    this.now = now;
    this.conversations = new Map();
    this.cooldowns = new Map();
  }

  poll() {
    const now = this.now();
    for (const [user, c] of this.conversations) {
      if (
        now >= c.expires ||
        !this.projection.isReleased(user, c.release) ||
        !this.projection.isReleased(this.adapter.user(c.owner), c.host)
      )
        this.close(user, c);
    }
  }

  disconnect(user) {
    const c = this.conversations.get(user);
    if (c) this.close(user, c, false);
    this.cooldowns.delete(user);
  }

  close(user, c, notify = true) {
    this.conversations.delete(user);
    this.finishObservation(c);
    if (notify && this.projection.isReleased(user, c.release))
      this.adapter.send(user, {
        customPacketType: TYPE,
        action: 'close',
        packetEpoch: c.release.token,
        conversation: c.id,
        speaker: c.speaker,
      });
  }

  finishObservation(c) {
    for (const [user, release] of c.observers) {
      if (this.projection.isReleased(user, release))
        this.adapter.send(user, {
          customPacketType: TYPE,
          action: 'observeEnd',
          packetEpoch: release.token,
          conversation: c.id,
          index: c.index,
          speaker: c.speaker,
        });
    }
    c.observers.clear();
  }

  view(user, actor, speaker, expectedOwner) {
    const view = this.projection.releasedProjection(user);
    const owner = view?.manifest.campaignOwner;
    if (
      !view ||
      view.release.playerDialogueVersion !== 2 ||
      view.manifest.actor !== actor ||
      !owner ||
      (expectedOwner !== undefined && owner !== expectedOwner) ||
      !this.authority.canObserveScene(actor, owner)
    )
      return null;
    const copy = view.manifest.references.find((ref) => ref.copy === speaker);
    if (
      copy?.kind !== 'actor' ||
      copy.disabled ||
      copy.deleted ||
      !this.adapter.sameCell(actor, speaker)
    )
      return null;
    return view;
  }

  choices(actor, speaker, path, release) {
    return this.adapter.choices(actor, speaker, path).filter(
      choice => (!choice.sharedResponse || release.sharedDialogueVersion === 1) &&
        (!choice.linkedReply || release.linkedDialogueVersion === 1),
    );
  }

  activate(user, actor, speaker) {
    const now = this.now();
    if ((this.cooldowns.get(user) ?? 0) > now) return;
    this.cooldowns.set(user, now + 300);
    const current = this.conversations.get(user);
    if (
      current?.actor === actor &&
      current.speaker === speaker &&
      now < current.expires &&
      this.projection.isReleased(user, current.release)
    )
      return;
    if (current) this.close(user, current);
    const view = this.view(user, actor, speaker);
    if (!view) return;
    const owner = view.manifest.campaignOwner;
    const host = this.view(this.adapter.user(owner), owner, speaker, owner);
    const choices = host && this.choices(actor, speaker, [], view.release);
    if (!choices?.length) return;
    const conversation = {
      actor,
      speaker,
      owner: view.manifest.campaignOwner,
      release: view.release,
      identity: view.manifest.identity,
      host: host.release,
      choices,
      id: randomBytes(16).toString('hex'),
      index: 1,
      path: [],
      turn: null,
      observers: new Map(),
      expires: now + 120000,
    };
    this.conversations.set(user, conversation);
    this.adapter.send(user, {
      customPacketType: TYPE,
      action: 'open',
      packetEpoch: view.release.token,
      conversation: conversation.id,
      index: 1,
      speaker,
      choices,
    });
  }

  packet(user, packet) {
    const c = this.conversations.get(user);
    if (!c || packet.packetEpoch !== c.release.token || packet.conversation !== c.id) return;
    if (packet.action === 'cancel') {
      this.close(user, c);
      return;
    }
    if (
      packet.index !== c.index ||
      !Number.isInteger(packet.info) ||
      packet.info <= 0 ||
      packet.info >= 0xff000000
    )
      return;
    if (
      this.now() >= c.expires ||
      !this.projection.isReleased(this.adapter.user(c.owner), c.host) ||
      this.view(user, c.actor, c.speaker, c.owner)?.release !== c.release
    ) {
      this.close(user, c);
      return;
    }
    if (packet.action === 'begin' && c.turn && c.turn.info !== packet.info) {
      this.close(user, c);
      return;
    }
    if (packet.action === 'begin' && !c.turn) {
      // Unsupported choices retire this conversation instead of treating the
      // previous accepted link as current after the player took another path.
      try {
        if (!c.choices.some((choice) => choice.info === packet.info))
          throw Error('Unissued dialogue choice');
        const path = [...c.path, packet.info];
        const turn = this.adapter.capture(c.actor, c.speaker, path);
        if (!canPresentTurn(turn, c.release))
          throw Error('Client cannot present this dialogue turn');
        const response = {};
        if (turn.responseInfo !== undefined) {
          response.responseInfo = turn.responseInfo;
          response.responseCount = turn.responseCount;
        }
        if (turn.continuation) response.continuation = turn.continuation;
        c.turn = { info: packet.info, finish: turn.finish, response };
        c.expires = this.now() + 120000;
        this.adapter.send(user, {
          customPacketType: TYPE,
          action: 'read',
          packetEpoch: c.release.token,
          conversation: c.id,
          index: c.index,
          speaker: c.speaker,
          topic: turn.topic,
          info: packet.info,
          ...response,
        });
        try {
          this.observe(c, turn.topic);
        } catch (error) {
          console.debug('Party dialogue observation unavailable', error);
        }
      } catch {
        this.close(user, c);
      }
    } else if (packet.action === 'end' && c.turn?.info === packet.info) {
      const turn = c.turn;
      this.conversations.delete(user); // A rejected or throwing finish is single use.
      this.finishObservation(c);
      try {
        if (!turn.finish()) {
          c.path.push(turn.info);
          c.turn = null;
          ++c.index;
          c.expires = this.now() + 120000;
          c.choices = c.index <= 12 ? this.choices(c.actor, c.speaker, c.path, c.release) : [];
          if (c.choices.length) {
            this.conversations.set(user, c);
            this.adapter.send(user, {
              customPacketType: TYPE,
              action: 'options',
              packetEpoch: c.release.token,
              conversation: c.id,
              index: c.index,
              speaker: c.speaker,
              choices: c.choices,
            });
            return;
          }
        }
      } catch (error) {
        this.close(user, c);
        throw error;
      }
      this.close(user, c);
    }
  }

  observe(c, topic) {
    for (const actor of new Set([c.owner, ...this.authority.snapshot(c.owner).members])) {
      if (actor === c.actor) continue;
      const user = this.adapter.user(actor);
      const view = this.view(user, actor, c.speaker, c.owner);
      if (!view || view.manifest.identity !== c.identity ||
          !canPresentTurn(c.turn.response, view.release)) continue;
      c.observers.set(user, view.release);
      this.adapter.send(user, {
        customPacketType: TYPE,
        action: 'observe',
        packetEpoch: view.release.token,
        speaker: c.speaker,
        topic,
        info: c.turn.info,
        ...c.turn.response,
        conversation: c.id,
        index: c.index,
      });
    }
  }
}

module.exports = { PlayerDialogue };
