import { Settings } from "../settings";
import { System, Log, SystemContext } from "./system";
import { arrival, road } from "../campaign/helgenWagonOnboarding";

type Mp = any; // TODO

function randomInteger(min: number, max: number) {
  const rand = min + Math.random() * (max + 1 - min);
  return Math.floor(rand);
}

export class Spawn implements System {
  systemName = "Spawn";
  constructor(private log: Log) { }

  async initAsync(ctx: SystemContext): Promise<void> {
    const settingsObject = await Settings.get();
    const spawn = (userId: number, userProfileId: number, discordRoleIds: string[], discordId?: string) => {
      const { startPoints } = settingsObject;
      // TODO: Show race menu if character is not created after relogging
      let actorId = ctx.svr.getActorsByProfileId(userProfileId)[0];
      if (actorId) {
        this.log("Loading character", actorId.toString(16));
        const request = { userId, handled: false };
        ctx.gm.emit("beforeSpawn", actorId, request);
        if (!request.handled) {
          ctx.svr.setEnabled(actorId, true);
          ctx.svr.setUserActor(userId, actorId);
        }
      } else {
        const idx = randomInteger(0, startPoints.length - 1);
        const onboard = (settingsObject.allSettings?.boyhouseInstances as { helgenWagonOnboarding?: boolean } | undefined)?.helgenWagonOnboarding === true;
        actorId = ctx.svr.createActor(
          0,
          onboard ? road.pos : startPoints[idx].pos,
          onboard ? road.rot[2] : startPoints[idx].angleZ,
          onboard ? 0x3c : +startPoints[idx].worldOrCell,
          userProfileId,
          (settingsObject.allSettings?.boyhouseInstances as { experimental?: boolean } | undefined)?.experimental === true
        );
        if (onboard) (ctx.svr as Mp).set(actorId, arrival, {status:"pending"});
        this.log("Creating character", actorId.toString(16));
        ctx.svr.setUserActor(userId, actorId);
        ctx.svr.setRaceMenuOpen(actorId, true);
      }

      const mp = ctx.svr as unknown as Mp;
      mp.set(actorId, "private.discordRoles", discordRoleIds);

      if (discordId !== undefined) {
        // This helps us to test if indexes registration works in LoadForm or not
        if (mp.get(actorId, "private.indexed.discordId") !== discordId) {
          mp.set(actorId, "private.indexed.discordId", discordId);
        }

        const forms = mp.findFormsByPropertyValue("private.indexed.discordId", discordId) as number[];
        console.log(`Found forms ${forms}`);
      }
      return actorId;
    };
    const listenerFn = (user: number, profile: number, roles: string[], discord?: string) => {
      if (!ctx.campaignLobby) return spawn(user, profile, roles, discord);
      if (!ctx.svr.isConnected(user) || ctx.svr.getUserActor(user)) return;
      const guid = ctx.svr.getUserGuid(user);
      const ownsConnection = () => ctx.svr.isConnected(user) && ctx.svr.getUserGuid(user) === guid;
      const lookup = () => {
        if (!ownsConnection() || ctx.svr.getUserActor(user))
          throw Error("The multiplayer connection has changed.");
        const actor = ctx.svr.getActorsByProfileId(profile)[0];
        if (actor && ctx.svr.isConnected(ctx.svr.getUserByActor(actor)))
          throw Error("This character is already playing.");
        return actor;
      };
      try {
        const actor = lookup();
        const name = actor ? ctx.svr.getActorName(actor) : "";
        ctx.campaignLobby.join(user, profile, name, () => {
          lookup();
          return spawn(user, profile, roles, discord);
        });
      } catch (error) {
        this.log("Lobby admission failed", error);
        if (ownsConnection()) ctx.svr.kick(user);
      }
    };
    ctx.gm.on("spawnAllowed", listenerFn);
    (ctx.svr as any)._onSpawnAllowed = listenerFn;
  }

  disconnect(userId: number, ctx: SystemContext): void {
    const actorId = ctx.svr.getUserActor(userId);
    if (actorId !== 0 && !ctx.svr.detachCampaignActor(userId)) {
      ctx.svr.setEnabled(actorId, false);
    }
  }
}
