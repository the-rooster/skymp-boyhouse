import { Movement } from "../sync/movement";
import { Animation } from "../sync/animation";
import { Appearance } from "../sync/appearance";
import { Equipment } from "../sync/equipment";
import { Inventory } from "../sync/inventory";
import { CampaignFactionRank } from '../sync/campaignFactions';
import { CreateActorMessageMainProps, CreateActorMessageAdditionalProps } from "src/services/messages/createActorMessage";

// Own properties (not inherited) are being assigned locally
export interface FormModel extends CreateActorMessageAdditionalProps, CreateActorMessageMainProps{
  // A server-assigned cart seat currently owns this actor's rendered movement and idle.
  helgenSeat?: true;
  helgenProcession?: true;
  helgenProcessionNpc?: boolean;
  campaignFactions?: CampaignFactionRank[];
  idx?: number;
  movement?: Movement;
  numMovementChanges?: number;
  numAppearanceChanges?: number;
  isMyClone?: boolean;
}

export interface WorldModel {
  forms: Array<FormModel | undefined>;
  playerCharacterFormIdx: number;
  playerCharacterRefrId: number;
}
