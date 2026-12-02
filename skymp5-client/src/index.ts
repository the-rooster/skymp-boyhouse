import {
  Game,
  Utility,
  once
} from "skyrimPlatform";
import { NativeHelgenService } from './services/services/nativeHelgenService';
import { SkympClient } from "./services/services/skympClient";

import * as sp from "skyrimPlatform";

import { BlockPapyrusEventsService } from './services/services/blockPapyrusEventsService';
import { EnforceLimitationsService } from './services/services/enforceLimitationsService';
import { LoadGameService } from './services/services/loadGameService';
import { SendInputsService } from './services/services/sendInputsService';
import { PlayerLoadoutService } from './services/services/playerLoadoutService';
import { NativeHelgenSurvivorService } from './services/services/nativeHelgenSurvivorService';
import { PlayerSpawnService } from './services/services/playerSpawnService';
import { ActorFactionsService } from './services/services/actorFactionsService';
import { ReferenceSuppressionService } from './services/services/referenceSuppressionService';
import { OwnedReferenceService } from './services/services/ownedReferenceService';
import { NativeReferenceOperationService } from './services/services/nativeReferenceOperationService';
import { NativeWorldProjectionService } from './services/services/nativeWorldProjectionService';
import { CampaignProjectionService } from './services/services/campaignProjectionService';
import { SinglePlayerService } from './services/services/singlePlayerService';
import { SpApiInteractor } from './services/spApiInteractor';
import { TimeService } from "./services/services/timeService";
import { SpVersionCheckService } from "./services/services/spVersionCheckService";
import { ConsoleCommandsService } from "./services/services/consoleCommandsService";
import { CampaignQuestService } from "./services/services/campaignQuestService";
import { LastInvService } from "./services/services/lastInvService";
import { ActivationService } from "./services/services/activationService";
import { CraftService } from "./services/services/craftService";
import { DropItemService } from "./services/services/dropItemService";
import { HitService } from "./services/services/hitService";
import { RagdollService } from "./services/services/ragdollService";
import { DeathService } from "./services/services/deathService";
import { ContainersService } from "./services/services/containersService";
import { NetworkingService } from "./services/services/networkingService";
import { RemoteServer } from "./services/services/remoteServer";
import { SpSnippetService } from "./services/services/spSnippetService";
import { SweetTaffyDynamicPerksService } from "./services/services/sweetTaffyDynamicPerksService";
import { SweetTaffySweetCantDropService } from "./services/services/sweetTaffySweetCantDropService";
import { SweetTaffyStaticPerksService } from "./services/services/sweetTaffyStaticPerksService";
import { DisableSkillAdvanceService } from "./services/services/disableSkillAdvanceService";
import { DisableFastTravelService } from "./services/services/disableFastTravelService";
import { DisableDifficultySelectionService } from "./services/services/disableDifficultySelectionService";
import { SweetTaffyPlayerCombatService } from "./services/services/sweetTaffyPlayerCombatService";
import { WorldCleanerService } from "./services/services/worldCleanerService";
import { SweetTaffySkillMenuService } from "./services/services/sweetTaffySkillMenuService";
import { LoadOrderVerificationService } from "./services/services/loadOrderVerificationService";
import { CampaignLobbyService } from "./services/services/campaignLobbyService";
import { CampaignPartyService } from "./services/services/campaignPartyService";
import { BrowserService } from "./services/services/browserService";
import { AuthService } from "./services/services/authService";
import { NetInfoService } from "./services/services/netInfoService";
import { AnimDebugService } from "./services/services/animDebugService";
import { TimersService } from "./services/services/timersService";
import { PlayerBowShotService } from "./services/services/playerBowShotService";
import { GamemodeEventSourceService } from "./services/services/gamemodeEventSourceService";
import { GamemodeUpdateService } from "./services/services/gamemodeUpdateService";
import { FrontHotReloadService } from "./services/services/frontHotReloadService";
import { BlockedAnimationsService } from "./services/services/blockedAnimationsService";
import { WorldView } from "./view/worldView";
import { KeyboardEventsService } from "./services/services/keyboardEventsService";
import { MagicSyncService } from "./services/services/magicSyncService";
import { ProfilingService } from "./services/services/profilingService";
import { SettingsService } from "./services/services/settingsService";
import { SweetCameraEnforcementService } from "./services/services/sweetCameraEnforcementService";
import { SweetTaffyNicknamesService } from "./services/services/sweetTaffyNicknamesService";
import { ServerJsVerificationService } from "./services/services/serverJsVerificationService";
import { SweetTaffyEvalService } from "./services/services/sweetTaffyEvalService";

const main = () => {
  try {
    const controller = SpApiInteractor.getControllerInstance();
    const projectionEngine = new NativeWorldProjectionService(sp, controller);

    const listeners = [
      new NativeHelgenService(sp, controller),
      new LoadGameService(sp, controller),
      new SinglePlayerService(sp, controller),
      new ReferenceSuppressionService(sp, controller),
      new NativeReferenceOperationService(sp, controller),
      new ActorFactionsService(sp, controller),
      new OwnedReferenceService(sp, controller),
      // Observe the final appearance before restoring the preview's loadout.
      new PlayerLoadoutService(sp, controller),
      new PlayerSpawnService(sp, controller),
      projectionEngine,
      // Establish the epoch gate before journal subscription and Auth login.
      new CampaignProjectionService(sp, controller, projectionEngine),
      new NativeHelgenSurvivorService(sp, controller, projectionEngine),
      new SkympClient(sp, controller),
      new SpVersionCheckService(sp, controller),
      new ConsoleCommandsService(sp, controller),
      new CampaignQuestService(sp, controller),
      new NetworkingService(sp, controller),
      new RemoteServer(sp, controller),
      new SpSnippetService(sp, controller),
      new SettingsService(sp, controller),
      new WorldCleanerService(sp, controller),
      new LoadOrderVerificationService(sp, controller),
      new BrowserService(sp, controller),
      new CampaignLobbyService(sp, controller),
      new CampaignPartyService(sp, controller),
      new AuthService(sp, controller),
      new NetInfoService(sp, controller),
      new AnimDebugService(sp, controller),
      new TimersService(sp, controller),
      new GamemodeEventSourceService(sp, controller),
      new GamemodeUpdateService(sp, controller),
      new FrontHotReloadService(sp, controller),
      new BlockedAnimationsService(sp, controller),
      new WorldView(sp, controller),
      new KeyboardEventsService(sp, controller),
      new ProfilingService(sp, controller),
      new ServerJsVerificationService(sp, controller)
    ];
    SpApiInteractor.setup(listeners);
    // Vanilla MQ101 must receive Papyrus and control its camera, clock,
    // animations, combat and skill settings from the first New Game frame.
    // Install world-mutating multiplayer listeners only when the server
    // selects a replication epoch (or immediately on a legacy connection).
    let installed = false;
    const installGameplay = () => {
      if (installed) return;
      installed = true;
      once("update", () => {
        Utility.setINIBool("bAlwaysActive:General", true);
        Game.setGameSettingInt("iDeathDropWeaponChance", 0);
        Utility.setINIFloat("fAutoVanityModeDelay:Camera", 3600);
      });
      SpApiInteractor.setup([
        new BlockPapyrusEventsService(sp, controller),
        new EnforceLimitationsService(sp, controller),
        new SendInputsService(sp, controller),
        new TimeService(sp, controller),
        new LastInvService(sp, controller),
        new ActivationService(sp, controller),
        new CraftService(sp, controller),
        new DropItemService(sp, controller),
        new HitService(sp, controller),
        new RagdollService(sp, controller),
        new DeathService(sp, controller),
        new ContainersService(sp, controller),
        new SweetTaffyDynamicPerksService(sp, controller),
        new SweetTaffyStaticPerksService(sp, controller),
        new SweetTaffySweetCantDropService(sp, controller),
        new SweetTaffyPlayerCombatService(sp, controller),
        new SweetTaffySkillMenuService(sp, controller),
        new SweetCameraEnforcementService(sp, controller),
        new SweetTaffyEvalService(sp, controller),
        new DisableSkillAdvanceService(sp, controller),
        new DisableFastTravelService(sp, controller),
        new DisableDifficultySelectionService(sp, controller),
        new PlayerBowShotService(sp, controller),
        new MagicSyncService(sp, controller),
        new SweetTaffyNicknamesService(sp, controller),
      ]);
    };
    if (sp.settings['skymp5-client']['campaign-projection'] === true && projectionEngine.supportsNativeHelgen)
      controller.emitter.on('multiplayerWorldSelected', installGameplay);
    else installGameplay();
  } catch (e) {
    // TODO: handle setup failure. will output to game console by default
    throw e;
  }
};

// [18.08.2023]
// I saw "attempt to call hooks.add while in hook context" error
// I'm not sure if it's a C++ bug in SkyrimPlatform or an artifact of webpack+hotreload
// But let's for now ensure that "main" executes inside tick context
once("tick", main);
