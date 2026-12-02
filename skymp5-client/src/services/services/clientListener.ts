import * as sp from "skyrimPlatform";
import { EventEmitterType } from "../events/events";

export interface ClientListenerEvents {
    on: typeof sp.on,
    once: typeof sp.once
};

// these are only available in the git version, so we augment the module
// TODO: use typings from the current codebase, not npm module
declare module "skyrimPlatform" {
    function nativeHelgenSurvivor(key:string, operation:'save'):string|false;
    function nativeHelgenSurvivor(key:string, operation:'load'|'commit'|'discard', ticket?:string):boolean;
    function nativeHelgenCheckpoint(key:string, operation:'revision'):string;
    function nativeHelgenCheckpoint(key:string, operation:'available'|'load'|'save'|'saveEscape'|'loadEscape'|'escapeAvailable'):boolean;
    function updateNativeHelgenVisuals(guestMask?:number):{status:string; seats:{index:number;x:number;y:number;visible:boolean}[]; horses:number[][]; carts:number[][]};
    function setNativeHelgenCombatTarget(enemy:number, enemyHandle:number, target:number, targetHandle:number):boolean;
    function resolveNativeHelgenEnemy(alias:number):number|undefined;
    function setNativeHelgenNamingPause(pause:boolean):boolean;
    function nativeHelgenMainMenu(start:boolean):boolean;
    function getCarriageRestrained(refrFormId:number,handle:number):boolean | undefined;
    function setCarriageIgnoreCombat(refrFormId:number,handle:number,ignore:boolean):boolean | undefined;
    function setSceneActorYaw(refrFormId: number, handle: number, degrees: number): boolean;
    function getQuestObjectiveText(questFormId: number, objectiveIndex: number): string | undefined;
    function getPlayerDialogueResponse(speaker: number, speakerHandle: number, topic: number, info: number): string[];
    function getSharedPlayerDialogueResponse(speaker: number, speakerHandle: number, topic: number, info: number, responseInfo: number, responseCount: number): string[];
    function setCollision(refrFormId:number, enabled:boolean):void;
    function getReferenceHandle(refrFormId: number): number;
    function setTextsVisibility(visibility: 'inheritBrowser' | 'off' | 'on'): void;
    function getTextsVisibility(): 'inheritBrowser' | 'off' | 'on';
    function setTextRefr(textId: number, refrFormId: number): void; // pass 0 to detach
    function setTextRefrNode(textId: number, nodeName: string): void;
    function setTextRefrOffset(textId: number, offset: number[]): void;
    function setTextRefrScreenOffset(textId: number, offset: number[]): void;
    function getTextRefr(textId: number): number;
    function getTextRefrNode(textId: number): string;
    function getTextRefrOffset(textId: number): number[];
    function getTextRefrScreenOffset(textId: number): number[];
}

export type Sp = Omit<typeof sp, "on" | "once">;

export abstract class ClientListener {
    // Don't let TypeScript treat this class as empty
    private _nonEmptyClassMark = '';
}

export type ClientListenerConstructor<T> = {
    new(...args: any[]): T;
    readonly name: string;
}

export type ListenerLookupController = {
    lookupListener<T extends ClientListener>(constructor: ClientListenerConstructor<T>): T;
};

export type EventsController = {
    readonly on: typeof sp.on,
    readonly once: typeof sp.once,
    readonly emitter: EventEmitterType
};

export type CombinedController = EventsController & ListenerLookupController;
