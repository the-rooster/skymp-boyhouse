/* eslint-disable @typescript-eslint/no-explicit-any */

import { EventEmitter } from "events";
import { ScampServer } from "../scampNative";

export interface SystemContext {
  svr: ScampServer;
  gm: EventEmitter;
  campaignLobby?: {
    join(user: number, profile: number, name: string, spawn: () => number): void;
  };
  // A verified synchronous driver must admit the complete party to the
  // original opening atomically, throwing before publication on failure.
  startCampaignOpening?: (leaderActor: number, actors: readonly number[]) => void;
}

export interface System {
  systemName: string;
  initAsync?: (ctx: SystemContext) => Promise<void>;
  updateAsync?: (ctx: SystemContext) => Promise<void>;
  connect?: (userId: number, ctx: SystemContext) => void;
  disconnect?: (userId: number, ctx: SystemContext) => void;
  customPacket?: (
    userId: number,
    type: string,
    content: Content,
    ctx: SystemContext
  ) => void;
}

export type Content = Record<string, any>;
export type Log = (...args: any) => void;
